import { emitLeadNamed } from '../sales-leads/lead-hooks';
import { Injectable, Optional } from '@nestjs/common';
import { CompanyReferralService } from '../billing/company-referral.service';
import * as argon2 from 'argon2';
import { AppException } from '../../common/http/app-exception';
import { UsersRepository } from '../users/users.repository';
import { GroupsRepository } from '../team/groups.repository';
import { FilesService } from '../files/files.service';
import { RefreshTokenRepository } from '../auth/refresh-token.repository';
import { SessionsService } from '../auth/sessions.service';
import { AccountsRepository } from '../auth/accounts.repository';
import { VelocityService } from '../velocity/velocity.service';
import { PlatformService } from '../platform/platform.service';
import { QaSwitchService } from '../auth/qa-switch.service';
import { AccountSecurityService } from '../auth/account-security.service';
import { assertPasswordStrong } from '../../common/auth/password-policy';
import { randomInt } from 'crypto';
import { DbService } from '../../database/db.service';
import { AccountDeletionService } from './account-deletion.service';

@Injectable()
export class AccountService {
  constructor(
    private readonly users: UsersRepository,
    private readonly groups: GroupsRepository,
    private readonly files: FilesService,
    private readonly refresh: RefreshTokenRepository,
    private readonly sessionsSvc: SessionsService,
    private readonly accounts: AccountsRepository,
    private readonly velocity: VelocityService,
    private readonly platform: PlatformService,
    private readonly qa: QaSwitchService,
    private readonly security: AccountSecurityService,
    private readonly db: DbService,
    private readonly deletion: AccountDeletionService,
    @Optional() private readonly companies?: CompanyReferralService,
  ) {}

  /** #4902, п. 1: режим уведомлений, тихие часы, Telegram — и куда сейчас всё доходит. */
  async notifyModes(tenantId: string, userId: string) {
    const r = await this.db.one<{ mode: string; quiet_from: string | null; quiet_to: string | null; telegram_all: boolean; tz: string | null; telegram: boolean; phones: number }>(
      `SELECT u.notify_mode AS mode, u.quiet_from, u.quiet_to, u.telegram_all, COALESCE(u.timezone, (SELECT t.timezone FROM tenants t WHERE t.id = u.tenant_id)) AS tz,
              EXISTS (SELECT 1 FROM telegram_accounts t WHERE t.tenant_id = u.tenant_id AND t.user_id = u.id) AS telegram,
              (SELECT count(*)::int FROM mobile_devices d WHERE d.user_id = u.id AND d.push_token IS NOT NULL) AS phones
         FROM users u WHERE u.tenant_id = $1 AND u.id = $2`, [tenantId, userId]);
    return {
      mode: r?.mode === 'all' ? 'all' : 'important', quietFrom: r?.quiet_from ?? null, quietTo: r?.quiet_to ?? null,
      telegramAll: !!r?.telegram_all, timezone: r?.tz || 'Europe/Moscow', telegram: !!r?.telegram, phones: r?.phones ?? 0,
    };
  }

  async setNotifyModes(tenantId: string, userId: string, p: { mode?: string; quietFrom?: string | null; quietTo?: string | null; telegramAll?: boolean }) {
    const hm = (v: string | null | undefined) => (v === undefined ? undefined : v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
    const from = hm(p.quietFrom);
    const to = hm(p.quietTo);
    await this.db.query(
      `UPDATE users SET notify_mode = COALESCE($3, notify_mode),
              quiet_from = CASE WHEN $4::boolean THEN $5 ELSE quiet_from END,
              quiet_to = CASE WHEN $6::boolean THEN $7 ELSE quiet_to END,
              telegram_all = COALESCE($8, telegram_all)
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, userId, p.mode === 'all' || p.mode === 'important' ? p.mode : null,
        from !== undefined, from ?? null, to !== undefined, to ?? null, p.telegramAll ?? null]);
    return this.notifyModes(tenantId, userId);
  }

  /**
   * #4863: ссылка «Знакомой команде» — qevo.one/?invite=<код> (#5175: ?ref= только у партнёров;
   * старые ссылки ?ref=<код команды> работают). Код доходит до регистрации, и мы знаем, какое пространство позвало новую команду. Код один на
   * пространство, выдаётся при первом запросе; без похожих букв (0/O, 1/I).
   */
  async referralLink(tenantId: string) {
    const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = (await this.db.one<{ referral_code: string | null }>(`SELECT referral_code FROM tenants WHERE id = $1`, [tenantId]))?.referral_code ?? null;
    for (let i = 0; !code && i < 5; i++) {
      const next = Array.from({ length: 7 }, () => ABC[randomInt(ABC.length)]).join('');
      code = (await this.db.one<{ referral_code: string }>(
        `UPDATE tenants SET referral_code = $2 WHERE id = $1 AND referral_code IS NULL
           AND NOT EXISTS (SELECT 1 FROM tenants WHERE referral_code = $2) RETURNING referral_code`, [tenantId, next]))?.referral_code ?? null;
      if (!code) code = (await this.db.one<{ referral_code: string | null }>(`SELECT referral_code FROM tenants WHERE id = $1`, [tenantId]))?.referral_code ?? null;
    }
    if (!code) throw AppException.conflict('Не удалось выдать ссылку — попробуйте ещё раз');
    const joined = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM signup_attribution WHERE referrer_tenant_id = $1`, [tenantId]);
    // #5755: в новой акции ссылка ведёт сразу на регистрацию своего пространства
    const url = this.companies && await this.companies.activeFor(tenantId) ? this.companies.linkOf(code) : `https://qevo.one/?invite=${code}`;
    return { code, url, joined: joined?.n ?? 0 };
  }

  async getMe(tenantId: string, userId: string, actorId?: string) {
    const p: any = await this.users.getProfile(tenantId, userId);
    if (!p) throw AppException.notFound('User not found');
    const groups = await this.groups.groupsForUser(tenantId, userId);
    const founderId = await this.users.founderId(tenantId);
    /*
      Техотдел платформы — отдельный признак, а не роль.

      Консоль техподдержки продукта не должна появляться у владельца клиентской
      организации: «owner» там означает хозяина компании, а не разработчика CRM.
    */
    const platformRole = await this.platform.roleOf(userId);
    const acc = await this.users.accountIdOf(tenantId, userId);
    if (acc?.account_id && !actorId) await this.deletion.cancelOnReturn(String(acc.account_id), tenantId, userId).catch(() => undefined);
    const protection = acc?.account_id
      ? await this.security.mfaStatus(String(acc.account_id)).catch(() => null)
      : null;
    return {
      id: p.id,
      // Клиенты и сделки — дело того, кто завёл компанию; приглашённым сотрудникам
      // этот раздел не нужен и в меню только мешает
      isFounder: !!founderId && String(founderId) === String(userId),
      tenantId,
      email: p.email,
      fullName: p.full_name,
      role: p.role_code,
      phone: p.phone,
      timezone: p.timezone,
      locale: p.locale,
      notifyPrefs: p.notify_prefs,
      /** Личное меню: порядок пунктов и скрытые разделы. */
      uiPrefs: p.ui_prefs ?? {},
      positionId: p.position_id,
      positionName: p.position_name,
      avatarFileId: p.avatar_file_id,
      avatarUrl: p.avatar_file_id ? `/api/files/${p.avatar_file_id}` : null,
      weeklyCapacityHours: Number(p.weekly_capacity_hours),
      // через сколько часов на проверке задача считается зависшей в «Пульсе команды»;
      // null — «как по умолчанию», значение по умолчанию живёт в RadarService
      radarStuckHours: p.radar_stuck_hours === null || p.radar_stuck_hours === undefined
        ? null : Number(p.radar_stuck_hours),
      // не ставить мне встречи на занятое время
      calendarBlockOverlap: p.calendar_block_overlap !== false,
      // день рождения: только день и месяц имеют значение, год никого не касается
      birthDate: p.birth_date ? String(p.birth_date).slice(0, 10) : null,
      groups,
      /** Я из техотдела вендора: по этому фронт решает, показывать ли консоль. */
      platformStaff: !!platformRole,
      platformAdmin: platformRole === 'admin' || platformRole === 'support_admin',
      /** Роль в техотделе: у инженера консоль другая — не очередь, а его эскалации. */
      platformRole,
      /** #1562: кнопка «Войти как qa test» и полоса возврата. Без строки допуска — canSwitch: false. */
      qaSwitch: await this.qa.status({ tenantId, userId, actorId }).catch(() => ({ canSwitch: false })),
      /** Почта подтверждена: иначе фронт показывает плашку «подтвердите почту». */
      emailVerified: protection ? protection.emailVerified : true,
      /** Включён ли вход по коду из приложения. */
      mfaEnabled: !!protection?.enabled,
      /** Организация требует второй фактор, а он не включён: фронт показывает только экран настройки. */
      mfaSetupRequired: protection && !protection.enabled
        ? await this.security.mfaSetupRequired({ tenant_id: tenantId, role_code: p.role_code, account_id: acc?.account_id ?? null }).catch(() => false)
        : false,
    };
  }

  async updateProfile(
    tenantId: string,
    userId: string,
    dto: {
      fullName?: string; phone?: string | null; timezone?: string; locale?: string;
      radarStuckHours?: number | null; calendarBlockOverlap?: boolean;
      birthDate?: string | null;
    },
  ) {
    const saved = await this.users.updateProfile(tenantId, userId, {
      full_name: dto.fullName,
      phone: dto.phone,
      timezone: dto.timezone,
      locale: dto.locale,
      radar_stuck_hours: dto.radarStuckHours,
      calendar_block_overlap: dto.calendarBlockOverlap,
      // пустая строка из формы — это «убрать дату», а не «не менять»
      birth_date: dto.birthDate === '' ? null : dto.birthDate,
    });
    // #5570: человек указал имя — оно появится в сообщении о лиде и в карточке
    if (dto.fullName) emitLeadNamed({ tenantId });
    return saved;
  }

  /** Смена пароля: проверка текущего, отзыв всех ПРОЧИХ сессий. */
  async changePassword(tenantId: string, userId: string, sessionId: string | undefined, currentPassword: string, newPassword: string) {
    const acc = await this.users.accountIdOf(tenantId, userId);
    const account = acc?.account_id ? await this.accounts.findById(acc.account_id) : null;
    if (!account || !(await argon2.verify(account.password_hash, currentPassword))) {
      throw AppException.validation('Текущий пароль неверный');
    }
    assertPasswordStrong(newPassword, account.email);
    await this.accounts.updatePassword(account.id, await argon2.hash(newPassword)); // пароль — на уровне аккаунта
    await this.sessionsSvc.revokeOthers(userId, sessionId); // прочие устройства разлогиниваются — сразу
    await this.security.auditAccount(String(account.id), 'auth.password_changed');
    return { changed: true };
  }

  async setAvatar(tenantId: string, userId: string, file: { buffer: Buffer; originalname: string; mimetype: string }) {
    const row = await this.files.upload({
      tenantId,
      userId,
      buffer: file.buffer,
      fileName: file.originalname,
      contentType: file.mimetype,
      ownerKind: 'avatar',
    });
    await this.users.setAvatar(tenantId, userId, row.id);
    return { avatarFileId: row.id, avatarUrl: `/api/files/${row.id}` };
  }

  async setNotifyPrefs(tenantId: string, userId: string, prefs: Record<string, unknown>) {
    await this.users.setNotifyPrefs(tenantId, userId, prefs);
    return { notifyPrefs: prefs };
  }

  /** Личная настройка меню: порядок и скрытые пункты. */
  async setUiPrefs(tenantId: string, userId: string, prefs: Record<string, unknown>) {
    return { uiPrefs: await this.users.setUiPrefs(tenantId, userId, prefs) };
  }

  // availability (self-service, влияет на ёмкость/прогноз — Этап 4)
  listAvailability(tenantId: string, userId: string) {
    return this.velocity.listAvailability(tenantId, userId);
  }
  addAvailability(tenantId: string, userId: string, kind: string, fromDate: string, toDate: string) {
    return this.velocity.addAvailability(tenantId, userId, kind, fromDate, toDate);
  }
  removeAvailability(tenantId: string, userId: string, id: string) {
    return this.velocity.removeAvailability(tenantId, userId, id);
  }

  // sessions
  sessions(userId: string, currentSid?: string) {
    return this.sessionsSvc.mine(userId, currentSid);
  }
  async revokeSession(userId: string, id: string) {
    await this.sessionsSvc.revokeMine(userId, id);
    return { revoked: true };
  }
  async revokeOtherSessions(userId: string, currentSid?: string) {
    await this.sessionsSvc.revokeOthers(userId, currentSid);
    return { revoked: true };
  }
}
