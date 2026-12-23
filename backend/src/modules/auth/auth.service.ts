import { PartnersService } from '../partners/partners.service';
import { emitLeadNamed, emitLeadSignup } from '../sales-leads/lead-hooks';
import { attributionParams, isTestSignup, SIGNUP_ATTRIBUTION_SQL, signupAttribution } from './signup-attribution';
import { Injectable, Optional } from '@nestjs/common';
import { OrgService } from '../org/org.service';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, randomUUID } from 'crypto';
import { PoolClient } from 'pg';

import { DbService } from '../../database/db.service';
import { TagsService } from '../tags/tags.service';
import { AppException } from '../../common/http/app-exception';
import {
  AccessTokenPayload,
  RoleCode,
} from '../../common/auth/jwt.types';
import { TenantsRepository } from '../tenants/tenants.repository';
import { UsersRepository, UserRow } from '../users/users.repository';
import { PublicUser, toPublicUser } from '../users/users.service';
import { RefreshTokenRepository } from './refresh-token.repository';
import { AccountsRepository } from './accounts.repository';
import { LoginDto, RegisterDto } from './auth.dto';
import { QaSwitchRepository } from './qa-switch.repository';
import { backRefusal } from './qa-switch.rules';
import { PolicyConsentsService } from '../legal/policy-consents.service';
import { assertPasswordStrong } from '../../common/auth/password-policy';
import { AccountSecurityService, MfaChallenge } from './account-security.service';
import { AuthThrottleService, RULES } from './auth-throttle.service';

interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SessionMeta {
  userAgent?: string;
  ip?: string;
  /** #5259: пояс браузера при регистрации — иначе всем ставилась Москва (и web.qevo.app в США). */
  timezone?: string | null;
}

export type SessionResult = { user: PublicUser; organizations: OrgRef[] } & TokenPair;
/** #4949: почта не подтверждена — сессии нет, письмо со ссылкой отправлено. */
export type VerifyRequired = { verifyRequired: true; email: string };
/** Вход: готовая сессия или, если включён второй фактор, просьба ввести код. */
export type LoginResult = SessionResult | MfaChallenge | VerifyRequired;

export interface OrgRef {
  tenantId: string;
  name: string;
  role: string;
  /** Логотип организации: рисуется в шапке вместо общего знака QEVO. */
  logoFileId: string | null;
}

/**
 * UTM-метки с кнопки сайта (#4779): только utm_*, строки до 200 знаков, не больше 10.
 * Пусто — null: строку пространства не трогаем.
 */
export function cleanUtm(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^utm_[a-z_]{1,20}$/.test(k) || typeof v !== 'string' || !v.trim()) continue;
    out[k] = v.trim().slice(0, 200);
    if (Object.keys(out).length >= 10) break;
  }
  return Object.keys(out).length ? out : null;
}

/** #5341 п. 1: сколько секунд сменённый refresh-токен ещё принимается (вторая вкладка, перезагрузка). */
const REFRESH_GRACE_SEC = 60;

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly tenants: TenantsRepository,
    private readonly users: UsersRepository,
    private readonly refreshTokens: RefreshTokenRepository,
    private readonly accounts: AccountsRepository,
    /** Базовый набор тегов новой организации: без него первый же фильтр пустой. */
    private readonly tags: TagsService,
    private readonly qa: QaSwitchRepository,
    /** #4675: галочка Политики конфиденциальности — в журнал вместе с регистрацией. */
    private readonly consents: PolicyConsentsService,
    /** Подтверждение почты, второй фактор, журнал входов (мастер-план релиза, этап 3). */
    private readonly security: AccountSecurityService,
    private readonly throttle: AuthThrottleService,
    /** #4615, 23.10: готовые должности новой компании (Генеральный директор, Руководитель отдела…). */
    @Optional() private readonly org?: OrgService,
    /** #5039: партнёрские коды и скидка клиентам партнёров. */
    @Optional() private readonly partners?: PartnersService,
  ) {}

  private orgRefs(rows: any[]): OrgRef[] {
    return rows.map((m) => ({
      tenantId: m.tenant_id, name: m.tenant_name, role: m.role_code,
      // Логотип показывается в шапке у всех, включая сотрудников: в онбординге
      // он лежит за ручкой владельца, а знать «чьё это пространство» нужно всем.
      logoFileId: m.tenant_logo_file_id ?? null,
    }));
  }

  /**
   * Регистрация: создаёт ГЛОБАЛЬНЫЙ аккаунт + первую организацию + owner-членство.
   * E-mail уникален глобально (одна личность = один аккаунт).
   */
  async register(dto: RegisterDto, meta?: SessionMeta): Promise<SessionResult | VerifyRequired> {
    // поле-ловушка: человек его не видит и не заполняет, бот заполняет всё подряд
    if (dto.website) throw AppException.validation('Не удалось зарегистрироваться. Обновите страницу и попробуйте ещё раз');
    await this.throttle.hit(RULES.registerIp, meta?.ip);
    PolicyConsentsService.assertPrivacy(dto.acceptPrivacy);
    assertPasswordStrong(dto.password, dto.email);
    if (await this.accounts.findByEmail(dto.email)) {
      throw AppException.conflict('Пользователь с таким email уже зарегистрирован — войдите и создайте организацию в кабинете');
    }
    const passwordHash = await argon2.hash(dto.password);
    const region = dto.dataRegion ?? 'eu';
    // #4779: имя и пространство — после входа; до тех пор понятные заглушки
    const fullName = dto.fullName?.trim() || dto.email.split('@')[0];
    const tenantName = dto.tenantName?.trim() || 'Моё пространство';
    const prefs = dto.fullName?.trim() && dto.tenantName?.trim() ? {} : { setupNames: true };

    const user = await this.db.withTransaction(async (client) => {
      const account = await this.accounts.create(dto.email, passwordHash, fullName, client);
      const tenant = await this.tenants.create(tenantName, region, client);
      const utm = cleanUtm(dto.utm);
      if (utm) await client.query(`UPDATE tenants SET signup_utm=$2 WHERE id=$1`, [tenant.id, JSON.stringify(utm)]);
      const res = await client.query<UserRow>(
        `INSERT INTO users (tenant_id, email, password_hash, full_name, role_id, account_id, ui_prefs)
         SELECT $1, $2, $3, $4, r.id, $5, $6::jsonb FROM roles r WHERE r.code = 'owner'
         RETURNING *, (SELECT code FROM roles WHERE code='owner') AS role_code`,
        [tenant.id, dto.email, passwordHash, fullName, account.id, JSON.stringify(prefs)],
      );
      // #4804: источник первой регистрации — для недельного отчёта по площадкам
      await client.query(SIGNUP_ATTRIBUTION_SQL, attributionParams(account.id, tenant.id, res.rows[0].id, { ...signupAttribution(dto.utm, dto.referrerHost, dto.referralCode), ymClientId: dto.metrikaClientId ?? null }));
      // #5259: пояс человека и пространства — по браузеру, а не «Europe/Moscow» по умолчанию
      if (meta?.timezone) {
        await client.query(`UPDATE users SET timezone = $2 WHERE id = $1`, [res.rows[0].id, meta.timezone]);
        await client.query(`UPDATE tenants SET timezone = $2 WHERE id = $1`, [tenant.id, meta.timezone]);
      }
      // #5247: метки test_reg / test1 — тестовая регистрация, в рекламные отчёты не идёт
      if (isTestSignup(dto.utm)) await client.query(`UPDATE tenants SET is_test = TRUE WHERE id = $1`, [tenant.id]);
      /*
        #5039: код партнёра — один раз, у первого пространства (следующие пространства и
        повторный вход его не трогают): даёт скидку 5 % на 12 месяцев с первой оплаты.
      */
      const partner = await this.partners?.resolve(dto.partnerCode) ?? null;
      if (partner) await client.query(`UPDATE tenants SET signup_ref = $2 WHERE id = $1 AND signup_ref IS NULL`, [tenant.id, partner]);
      else if (dto.partnerCode?.trim() && dto.partnerCode.trim().toUpperCase() !== String(dto.referralCode ?? '').trim().toUpperCase()) {
        this.partners?.warnUnknown(dto.partnerCode, `регистрация ${dto.email.replace(/^[^@]+/, '***')}`);
      }
      // #5039 (15.12): ClientID Метрики сохраняется при первой регистрации (только с согласием) — выше, в signup_attribution
      if (partner) {
        await client.query(
          `UPDATE signup_attribution SET partner_code = COALESCE(partner_code, $3) WHERE account_id = $1 AND tenant_id = $2`, [account.id, tenant.id, partner]);
      }
      // согласие — в той же транзакции: аккаунта без записи о нём быть не должно
      await this.consents.record(
        { tenantId: tenant.id, userId: res.rows[0].id, policy: 'privacy', context: { flow: 'register' } },
        meta, client,
      );
      return res.rows[0];
    });

    // #5268: карточка лида на доске «Продажи QEVO» (тестовые — по меткам — пропускаются)
    emitLeadSignup({ tenantId: String(user.tenant_id), userId: String(user.id) });
    // Пять базовых тегов — в стороне от регистрации: сбой в них не должен мешать
    // человеку войти, а список тегов он увидит в первой же задаче.
    void this.tags.seedDefaults(String(user.tenant_id));
    await this.org?.seedDefaults(String(user.tenant_id));
    // письмо со ссылкой подтверждения — в очередь; сбой почты не мешает войти
    await this.security.sendVerification(String(user.account_id)).catch(() => undefined);
    await this.security.auditUser({ tenantId: String(user.tenant_id), userId: String(user.id), name: user.full_name }, 'auth.registered', meta);
    // #4949: войти можно только после перехода по ссылке из письма
    if (this.security.needsVerification({ email: dto.email })) return { verifyRequired: true, email: dto.email };
    const tokens = await this.issueTokens(user, meta);
    const orgs = this.orgRefs(await this.users.membershipsByAccount(user.account_id as string));
    return { user: toPublicUser(user), organizations: orgs, ...tokens };
  }

  /** Вход по ГЛОБАЛЬНОМУ аккаунту; активная организация — выбранная или первая. */
  async login(dto: LoginDto, meta?: SessionMeta): Promise<LoginResult> {
    // два счётчика (мастер-план §16): все попытки с адреса и неудачи по почте
    await this.throttle.hit(RULES.loginIp, meta?.ip);
    await this.throttle.check(RULES.loginFail, dto.email);
    const account = await this.accounts.findByEmail(dto.email);
    if (!account || !(await argon2.verify(account.password_hash, dto.password))) {
      const fails = await this.throttle.fail(RULES.loginFail, dto.email);
      if (account) await this.auditFailed(String(account.id), fails >= RULES.loginFail.limit, meta);
      // одна и та же фраза: по ответу нельзя узнать, есть ли такой аккаунт
      throw AppException.unauthorized('Неверный email или пароль');
    }
    await this.throttle.reset(RULES.loginFail, dto.email);
    // #4949: почта не подтверждена — шлём письмо ещё раз (с лимитом) и сессию не выдаём
    if (this.security.needsVerification(account)) {
      await this.security.resendQuiet(String(account.id));
      return { verifyRequired: true, email: account.email };
    }

    const memberships = await this.users.membershipsByAccount(account.id);
    if (memberships.length === 0) throw AppException.unauthorized('У аккаунта нет активных организаций');

    // явно выбранное пространство; иначе — где работал последним (см. preferredTenant)
    const target = (dto.tenantId && memberships.find((m: any) => String(m.tenant_id) === String(dto.tenantId)))
      ? dto.tenantId
      : (await this.users.preferredTenant(String(account.id))) ?? (memberships[0] as any).tenant_id;
    const user = await this.users.findActiveByAccountAndTenant(account.id, target);
    if (!user) throw AppException.unauthorized('Нет доступа к организации');

    if (await this.security.mfaEnabled(String(account.id))) return this.security.issueChallenge(String(account.id), user);
    await this.auditLogin(user, meta, 'password');
    const tokens = await this.issueTokens(user, meta);
    return { user: toPublicUser(user), organizations: this.orgRefs(memberships), ...tokens };
  }

  /** Второй шаг входа: код из приложения или резервный код → обычная сессия. */
  async loginMfa(mfaToken: string, code: string, meta?: SessionMeta): Promise<SessionResult> {
    const ok = await this.security.passChallenge(mfaToken, code, meta);
    const user = await this.users.findActiveByAccountAndTenant(ok.accountId, ok.tenantId);
    if (!user || String(user.id) !== ok.userId) throw AppException.unauthorized('Нет доступа к организации');
    await this.auditLogin(user, meta, ok.viaRecovery ? 'mfa_recovery' : 'mfa');
    return this.session(user, meta);
  }

  private auditLogin(user: UserRow, meta: SessionMeta | undefined, method: string) {
    return this.security.auditUser(
      { tenantId: String(user.tenant_id), userId: String(user.id), name: user.full_name }, 'auth.login', meta, { method },
    );
  }

  /** Неудачный вход — в журнал организации, где человек работает (владелец видит подбор пароля). */
  private async auditFailed(accountId: string, locked: boolean, meta?: SessionMeta) {
    const home = await this.users.preferredTenant(accountId).catch(() => null);
    const member = home ? await this.users.findActiveByAccountAndTenant(accountId, home) : null;
    if (!member) return;
    await this.security.auditUser(
      { tenantId: String(member.tenant_id), userId: String(member.id), name: member.full_name },
      locked ? 'auth.login_locked' : 'auth.login_failed', meta,
    );
  }

  /**
   * Собрать сессию для уже найденного сотрудника.
   *
   * Отдельный вход (через Google, Telegram) заканчивается тем же самым, что и вход по
   * паролю: пара токенов и список организаций. Чтобы это «то же самое» не разошлось со
   * временем, оно живёт здесь в одном месте, а не повторяется в каждом провайдере.
   */
  async sessionFor(user: UserRow, meta?: SessionMeta): Promise<LoginResult> {
    // второй фактор действует при любом способе входа — иначе его обходили бы через Telegram
    if (user.account_id && (await this.security.mfaEnabled(String(user.account_id)))) {
      return this.security.issueChallenge(String(user.account_id), user);
    }
    await this.auditLogin(user, meta, 'social');
    return this.session(user, meta);
  }

  /**
   * #5292: вход по ссылке подтверждения почты — владение ящиком доказано, пароль не спрашиваем
   * (второй фактор, если включён, всё равно спросим). Пространство — где работал последним.
   */
  async sessionAfterVerify(accountId: string, meta?: SessionMeta): Promise<LoginResult | null> {
    const memberships = await this.users.membershipsByAccount(accountId);
    if (!memberships.length) return null;
    const target = (await this.users.preferredTenant(accountId)) ?? (memberships[0] as any).tenant_id;
    const user = await this.users.findActiveByAccountAndTenant(accountId, target);
    if (!user) return null;
    if (await this.security.mfaEnabled(accountId)) return this.security.issueChallenge(accountId, user);
    await this.auditLogin(user, meta, 'email_link');
    const tokens = await this.issueTokens(user, meta);
    return { user: toPublicUser(user), organizations: this.orgRefs(memberships), ...tokens };
  }

  /** Пара токенов и список организаций — без проверок входа. */
  private async session(user: UserRow, meta?: SessionMeta): Promise<SessionResult> {
    const tokens = await this.issueTokens(user, meta);
    const orgs = user.account_id
      ? this.orgRefs(await this.users.membershipsByAccount(String(user.account_id)))
      : [];
    return { user: toPublicUser(user), organizations: orgs, ...tokens };
  }

  /** Найти членство аккаунта: пространство, где работал последним, иначе рабочее, иначе первое. */
  async memberOf(accountId: string): Promise<UserRow | null> {
    const tenantId = await this.users.preferredTenant(accountId);
    return tenantId ? this.users.findActiveByAccountAndTenant(accountId, tenantId) : null;
  }

  /**
   * Завести аккаунт и первую организацию человеку, пришедшему от провайдера.
   *
   * Пароля у него нет и не будет до тех пор, пока он сам его не назначит по ссылке
   * восстановления: кладём хеш случайной строки, которую никто не видел. Пустой хеш или
   * заранее известное значение сделали бы такой аккаунт открытым для входа по паролю.
   */
  async createOwnerAccount(
    email: string,
    fullName: string,
    tenantName: string,
    link?: (accountId: string, client: PoolClient) => Promise<void>,
    meta?: SessionMeta,
    /** Откуда пришёл человек — в журнал согласия (#4675); галочку проверяет вызывающий. */
    consentFlow = 'social',
    prefs: Record<string, unknown> = {},
  ): Promise<SessionResult> {
    const user = await this.createOwnerUser(email, fullName, tenantName, link, meta, { flow: consentFlow }, prefs);
    // свежий аккаунт: второго фактора у него быть не может
    return this.session(user, meta);
  }

  /**
   * То же без сессии: аккаунт, организация, владелец и запись согласия одной транзакцией.
   * Telegram-бот (#4619) заводит пространство в чате, а войти человек решит позже —
   * ссылкой без пароля; лишняя сессия в журнале «Мои устройства» ему ни к чему.
   * consentContext — что положить в журнал согласия ({flow, telegramUserId…}).
   */
  async createOwnerUser(
    email: string,
    fullName: string,
    tenantName: string,
    link: ((accountId: string, client: PoolClient) => Promise<void>) | undefined,
    meta: SessionMeta | undefined,
    consentContext: Record<string, unknown>,
    prefs: Record<string, unknown> = {},
  ): Promise<UserRow> {
    if (await this.accounts.findByEmail(email)) {
      throw AppException.conflict('Пользователь с таким email уже зарегистрирован — войдите и привяжите вход в профиле');
    }
    const passwordHash = await argon2.hash(randomUUID() + randomUUID());

    const user = await this.db.withTransaction(async (client) => {
      const account = await this.accounts.create(email, passwordHash, fullName, client);
      if (link) await link(String(account.id), client);
      const tenant = await this.tenants.create(tenantName, 'eu', client);
      const res = await client.query<UserRow>(
        `INSERT INTO users (tenant_id, email, password_hash, full_name, role_id, account_id, ui_prefs)
         SELECT $1, $2, $3, $4, r.id, $5, $6::jsonb FROM roles r WHERE r.code = 'owner'
         RETURNING *, (SELECT code FROM roles WHERE code='owner') AS role_code`,
        [tenant.id, email, passwordHash, fullName, account.id, JSON.stringify(prefs)],
      );
      // #5259: пояс — по браузеру, как при регистрации по почте
      if (meta?.timezone) {
        await client.query(`UPDATE users SET timezone = $2 WHERE id = $1`, [res.rows[0].id, meta.timezone]);
        await client.query(`UPDATE tenants SET timezone = $2 WHERE id = $1`, [tenant.id, meta.timezone]);
      }
      // #4804: из Telegram-бота меток нет — «direct», источник — Telegram
      await client.query(SIGNUP_ATTRIBUTION_SQL, attributionParams(account.id, tenant.id, res.rows[0].id, signupAttribution(null, 't.me')));
      await this.consents.record(
        { tenantId: tenant.id, userId: res.rows[0].id, policy: 'privacy', context: consentContext },
        meta, client,
      );
      return res.rows[0];
    });

    void this.tags.seedDefaults(String(user.tenant_id));
    await this.org?.seedDefaults(String(user.tenant_id));
    return user;
  }

  /** Список организаций аккаунта текущего пользователя. */
  async organizations(tenantId: string, userId: string): Promise<OrgRef[]> {
    const acc = await this.users.accountIdOf(tenantId, userId);
    if (!acc?.account_id) return [];
    return this.orgRefs(await this.users.membershipsByAccount(acc.account_id));
  }

  /** Переключение активной организации — новый токен для другого членства. */
  async switchOrg(tenantId: string, userId: string, targetTenantId: string, meta?: SessionMeta) {
    const acc = await this.users.accountIdOf(tenantId, userId);
    if (!acc?.account_id) throw AppException.forbidden('Нет аккаунта');
    const member = await this.users.findActiveByAccountAndTenant(acc.account_id, targetTenantId);
    if (!member) throw AppException.forbidden('Вы не состоите в этой организации');
    const tokens = await this.issueTokens(member, meta);
    return { user: toPublicUser(member), ...tokens };
  }

  /** Создать новую организацию для текущего аккаунта (owner). */
  async createOrg(tenantId: string, userId: string, name: string, meta?: SessionMeta) {
    const acc = await this.users.accountIdOf(tenantId, userId);
    if (!acc?.account_id) throw AppException.forbidden('Нет аккаунта');
    const account = await this.accounts.findById(acc.account_id);
    if (!account) throw AppException.forbidden('Аккаунт не найден');

    const member = await this.db.withTransaction(async (client) => {
      const tenant = await this.tenants.create(name, 'eu', client);
      const res = await client.query<UserRow>(
        `INSERT INTO users (tenant_id, email, password_hash, full_name, role_id, account_id)
         SELECT $1, $2, $3, $4, r.id, $5 FROM roles r WHERE r.code = 'owner'
         RETURNING *, (SELECT code FROM roles WHERE code='owner') AS role_code`,
        [tenant.id, account.email, account.password_hash, account.full_name, account.id],
      );
      return res.rows[0];
    });
    void this.tags.seedDefaults(String(member.tenant_id));
    void this.org?.seedDefaults(String(member.tenant_id));
    const tokens = await this.issueTokens(member, meta);
    return { user: toPublicUser(member), ...tokens };
  }

  /**
   * Переименовать текущее пространство.
   *
   * Только владелец — тот, кто его создал (создатель и получает роль owner). Название
   * видят все участники в панели и в письмах, поэтому менять его должен один человек,
   * а не каждый, кому дали доступ.
   */
  async renameOrg(tenantId: string, role: string, name: string) {
    if (role !== 'owner') throw AppException.forbidden('Переименовать пространство может только его создатель');
    const clean = String(name ?? '').trim();
    if (clean.length < 2) throw AppException.validation('Название слишком короткое');
    const row = await this.tenants.rename(tenantId, clean.slice(0, 160));
    if (!row) throw AppException.notFound('Пространство не найдено');
    // #5080 п. 1c-4: окно «Давайте познакомимся» сохранено — время цели team_created для офлайн-конверсий
    await this.db.query(`UPDATE signup_attribution SET team_created_at = now() WHERE tenant_id = $1 AND team_created_at IS NULL`, [tenantId]).catch(() => undefined);
    emitLeadNamed({ tenantId: String(row.id) });
    return { tenantId: String(row.id), name: row.name };
  }

  /** Ротация: проверяет refresh, отзывает старый, выдаёт новую пару. */
  async refresh(refreshToken: string, meta?: SessionMeta): Promise<TokenPair> {
    let payload: { sub: string; tenantId: string; act?: string };
    try {
      payload = await this.jwt.verifyAsync(refreshToken, {
        secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw AppException.unauthorized('Invalid refresh token');
    }

    const hash = this.sha256(refreshToken);
    const active = await this.refreshTokens.findActiveByHash(hash);
    // #5341 п. 1: тот же токен из второй вкладки или после перезагрузки посреди обновления
    const row = active ?? await this.refreshTokens.findGraceByHash(hash, REFRESH_GRACE_SEC);
    if (!row) throw AppException.unauthorized('Refresh token revoked or expired');

    const user = await this.users.findById(payload.tenantId, payload.sub);
    if (!user || !user.is_active) throw AppException.unauthorized('User inactive');

    /*
      #1562: сессия тестового сотрудника продолжается, только пока жива строка допуска
      и сам вошедший. Убрали строку — обновить токен нельзя, сессия кончилась.
    */
    const actorId = payload.act ? String(payload.act) : undefined;
    if (actorId) {
      const refusal = backRefusal({
        tenantId: String(payload.tenantId), currentId: String(payload.sub), actorId,
        hasAccess: await this.qa.hasAccess(String(payload.tenantId), actorId, String(payload.sub)),
        actor: await this.qa.person(String(payload.tenantId), actorId),
      });
      if (refusal) {
        await this.refreshTokens.revoke(row.id);
        throw AppException.unauthorized('Сессия тестового сотрудника закрыта');
      }
    }

    const pair = await this.issueTokens(user, meta, actorId);
    if (active) {
      const sid = (this.jwt.decode(pair.accessToken) as { sid?: string } | null)?.sid;
      if (sid) await this.refreshTokens.rotate(row.id, String(sid));
      else await this.refreshTokens.revoke(row.id);
    }
    return pair;
  }

  async logout(refreshToken: string): Promise<void> {
    await this.refreshTokens.revokeByHash(this.sha256(refreshToken));
  }

  /** #1562: пара токенов для переключения на тестового сотрудника и обратно. */
  issueFor(user: UserRow, meta: SessionMeta | undefined, actorId?: string): Promise<TokenPair> {
    return this.issueTokens(user, meta, actorId);
  }

  private async issueTokens(user: UserRow, meta?: SessionMeta, actorId?: string): Promise<TokenPair> {
    const accessTtl = Number(this.config.get('JWT_ACCESS_TTL') ?? 900);
    const refreshTtl = Number(this.config.get('JWT_REFRESH_TTL') ?? 2_592_000);

    // refresh-токен и его строку создаём ПЕРВЫМИ — id строки кладём в access как sid
    const jti = randomUUID();
    const refreshToken = await this.jwt.signAsync(
      { sub: user.id, tenantId: user.tenant_id, jti, ...(actorId ? { act: actorId } : {}) },
      { secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'), expiresIn: refreshTtl },
    );
    const expiresAt = new Date(Date.now() + refreshTtl * 1000);
    const row = await this.refreshTokens.create(user.id, this.sha256(refreshToken), expiresAt, meta);
    // где человек сейчас работает — туда и следующий вход (вход, переключение, обновление сессии);
    // сессия тестового сотрудника (#1562) его «последнее пространство» не трогает
    if (user.account_id && !actorId) {
      await this.users.rememberTenant(String(user.account_id), String(user.tenant_id)).catch(() => undefined);
    }

    // организация требует второй фактор, а он не включён — токен только для его настройки
    const mustSetUpMfa = !actorId && (await this.security.mfaSetupRequired(user).catch(() => false));
    const accessPayload: AccessTokenPayload = {
      sub: user.id,
      tenantId: user.tenant_id,
      role: user.role_code as RoleCode,
      email: user.email,
      sid: row.id,
      ...(actorId ? { act: actorId } : {}),
      ...(mustSetUpMfa ? { mfa: 'setup' as const } : {}),
    };
    const accessToken = await this.jwt.signAsync(accessPayload, {
      secret: this.config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      expiresIn: accessTtl,
    });

    return { accessToken, refreshToken, expiresIn: accessTtl };
  }

  private sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
