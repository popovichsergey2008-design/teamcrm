import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { DbService } from '../../database/db.service';
import { AccountSecurityService } from '../auth/account-security.service';
import { PushService } from '../notifications/push.service';
import { VaultCrypto } from './vault-crypto';
import {
  ALL, Company, Contact, DEFAULT_SECTIONS, domainNorm, isMail, isPublicMail, loginContact, mailNorm, markOf, marksText, NONE, notCompany, passwordStale, People, Perm, permOf, phoneNorm,
} from './vault-rules';

export interface ItemInput {
  sectionId?: string; service?: string; url?: string | null; login?: string | null; password?: string | null; note?: string | null;
  ownerUserId?: string; userIds?: string[]; contacts?: { kind: 'email' | 'phone'; value: string; isPersonal?: boolean; personalUserId?: string | null }[];
}
interface ItemRow {
  id: string; section_id: string; seal: string; service: string; url: string | null; login: string | null; password_enc: string | null;
  password_changed_at: Date | null; note_enc: string | null; owner_user_id: string; owner_name: string; owner_active: boolean;
  created_at: Date; updated_at: Date; user_ids: string[];
  contacts: { id: string; kind: 'email' | 'phone'; value: string; is_personal: boolean; personal_user_id: string | null }[] | null;
}
export interface Ctx { company: Company; people: People }
type Access = { owner: boolean; name: string; perms: Map<string, Perm> };

/** Сколько без обращений к паролям держится подтверждённый вход. */
const IDLE_MIN = 30;
const NOT_FOUND = 'Доступ не найден';

/** #5682, волна 1: разделы, карточки, пометки, права и журнал. Права каждый раз читаем из базы, а не из токена. */
@Injectable()
export class VaultService {
  private readonly log = new Logger('Vault');

  constructor(private readonly db: DbService, private readonly crypto: VaultCrypto, private readonly security: AccountSecurityService, private readonly push: PushService) {}

  /**
   * Раздел закрыт для клиентов до проверки безопасности внешним специалистом (ТЗ, «Безопасность», п. 5):
   * открыт только пространствам из VAULT_TENANTS, по умолчанию — своему (QEVO TEAM, #5698 п. 3)
   * и, на русском сервере, тестовому 148. «*» — всем.
   */
  enabled(tenantId: string): boolean {
    const list = (process.env.VAULT_TENANTS ?? (home() === '2' ? '2,148' : home())).split(',').map((x) => x.trim());
    return list.includes('*') || list.includes(String(tenantId));
  }

  /** #5699: личные почты и номера можно сохранить только в своём пространстве; у клиентов — нельзя. */
  strict(tenantId: string): boolean { return String(tenantId) !== home(); }

  /** Кто пришёл и что ему можно. Ключ доступа по API и клиент портала в «Доступы» не ходят. */
  async access(u: AuthUser): Promise<Access> {
    if (!this.enabled(u.tenantId)) throw AppException.notFound('Раздел не найден');
    if (!u.sessionId) throw AppException.forbidden('Раздел «Доступы» открывается только после входа в QEVO');
    const me = await this.db.one<{ role: string; full_name: string }>(
      `SELECT r.code AS role, u.full_name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1 AND u.id = $2::bigint AND u.is_active`, [u.tenantId, u.userId]);
    if (!me || me.role === 'client') throw AppException.forbidden('Раздел «Доступы» вам недоступен');
    const owner = me.role === 'owner';
    const rows = await this.db.many<{ id: string; l: boolean; r: boolean; e: boolean }>(
      `SELECT s.id::text, coalesce(bool_or(g.can_list), false) AS l, coalesce(bool_or(g.can_reveal), false) AS r, coalesce(bool_or(g.can_edit), false) AS e
         FROM vault_sections s LEFT JOIN vault_grants g ON g.section_id = s.id AND (g.user_id = $2::bigint OR g.role = $3)
        WHERE s.tenant_id = $1 GROUP BY s.id`, [u.tenantId, u.userId, me.role]);
    return { owner, name: me.full_name, perms: new Map(rows.map((x) => [x.id, owner ? ALL : permOf({ list: x.l, reveal: x.r, edit: x.e })])) };
  }

  private boss = async (u: AuthUser): Promise<boolean> => {
    const r = await this.db.one<{ code: string }>(`SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id=$1 AND u.id=$2::bigint AND u.is_active`, [u.tenantId, u.userId]);
    return r?.code === 'owner' || r?.code === 'manager';
  };

  async write(q: { query: (t: string, p?: any[]) => Promise<unknown> }, u: { tenantId: string; userId: string | null }, name: string, action: string, item: { id: string; service: string } | null, details?: Record<string, unknown>) {
    await q.query(`INSERT INTO vault_log (tenant_id, item_id, item_name, user_id, user_name, action, details) VALUES ($1,$2::bigint,$3,$4::bigint,$5,$6,$7::jsonb)`,
      [u.tenantId, item?.id ?? null, item?.service ?? null, u.userId, name, action, details ? JSON.stringify(details) : null]);
  }

  private async seed(tenantId: string) {
    await this.db.withTransaction(async (c) => {
      const r = await c.query(`INSERT INTO vault_state (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenantId]);
      if (!r.rowCount) return;
      for (const [i, s] of DEFAULT_SECTIONS.entries()) {
        await c.query(`INSERT INTO vault_sections (tenant_id, name, code, position) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [tenantId, s.name, s.code, i]);
      }
    });
  }

  async context(tenantId: string): Promise<Ctx> {
    const [cc, users] = await Promise.all([
      this.db.many<{ kind: string; value: string }>(`SELECT kind, value FROM vault_company_contacts WHERE tenant_id=$1`, [tenantId]),
      this.db.many<{ id: string; full_name: string; email: string; phone: string | null }>(
        `SELECT u.id::text, u.full_name, u.email, u.phone FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND r.code <> 'client'`, [tenantId]),
    ]);
    const pick = (k: string) => new Set(cc.filter((x) => x.kind === k).map((x) => x.value));
    const people: People = { byPhone: new Map(), byEmail: new Map(), byId: new Map() };
    for (const x of users) {
      const p = { id: x.id, name: x.full_name };
      people.byId.set(x.id, p);
      people.byEmail.set(mailNorm(x.email), p);
      const ph = x.phone ? phoneNorm(x.phone) : null;
      if (ph) people.byPhone.set(ph, p);
    }
    return { company: { domains: pick('domain'), emails: pick('email'), phones: pick('phone') }, people };
  }

  async rows(tenantId: string, id?: string): Promise<ItemRow[]> {
    return this.db.many<ItemRow>(
      `SELECT i.id::text, i.section_id::text, i.seal::text, i.service, i.url, i.login, i.password_enc, i.password_changed_at, i.note_enc,
              i.owner_user_id::text, o.full_name AS owner_name, o.is_active AS owner_active, i.created_at, i.updated_at,
              ARRAY(SELECT x.user_id::text FROM vault_item_users x WHERE x.item_id = i.id) AS user_ids,
              (SELECT json_agg(json_build_object('id', c.id::text, 'kind', c.kind, 'value', c.value, 'is_personal', c.is_personal, 'personal_user_id', c.personal_user_id::text) ORDER BY c.position, c.id)
                 FROM vault_contacts c WHERE c.item_id = i.id) AS contacts
         FROM vault_items i JOIN users o ON o.id = i.owner_user_id
        WHERE i.tenant_id = $1 AND i.deleted_at IS NULL AND ($2::bigint IS NULL OR i.id = $2::bigint) ORDER BY lower(i.service), i.id`, [tenantId, id ?? null]);
  }

  /** Что уходит в браузер. Пароля здесь нет — только «задан» и дата смены. */
  view(r: ItemRow, ctx: Ctx, perm: Perm) {
    const contacts = (r.contacts ?? []).map((c) => {
      const m = markOf({ kind: c.kind, value: c.value, isPersonal: c.is_personal, personalUserId: c.personal_user_id }, ctx.company, ctx.people);
      return { id: c.id, kind: c.kind, value: c.value, mark: m.mark, person: m.person, isPersonal: c.is_personal, personalUserId: c.personal_user_id };
    });
    const has = (k: string) => contacts.some((c) => c.kind === k);
    return {
      id: r.id, sectionId: r.section_id, service: r.service, url: r.url, login: r.login, contacts,
      hasPassword: !!r.password_enc, passwordChangedAt: r.password_changed_at, stale: passwordStale(r.password_changed_at),
      risk: contacts.some((c) => c.mark === 'personal'), missing: !has('email') || !has('phone'),
      owner: { id: r.owner_user_id, name: r.owner_name, active: r.owner_active },
      users: r.user_ids.map((x) => ctx.people.byId.get(x)).filter((x): x is { id: string; name: string } => !!x), can: perm,
    };
  }

  /** #5698, п. 2: человек ушёл и знал пароль, а его с тех пор не сменили. «who» — кто ушёл. */
  private async leftovers(tenantId: string): Promise<{ id: string; section: string; who: string; open: boolean }[]> {
    return this.db.many(
      `SELECT DISTINCT ON (l.item_id) l.item_id::text AS id, i.section_id::text AS section, coalesce(l.details->>'whom', '') AS who,
              (i.password_changed_at IS NULL OR i.password_changed_at < l.at) AS open
         FROM vault_log l JOIN vault_items i ON i.id = l.item_id AND i.deleted_at IS NULL
        WHERE l.tenant_id=$1 AND l.action='leave' AND jsonb_exists(l.details->'actions', 'password')
        ORDER BY l.item_id, l.id DESC`, [tenantId]);
  }

  /** Весь раздел одним ответом: разделы, доступы, мои права. */
  async board(u: AuthUser) {
    if (!this.enabled(u.tenantId)) return { enabled: false as const };
    await this.access(u);
    await this.seed(u.tenantId);
    const [a, sections, rows, ctx, boss, left] = await Promise.all([
      this.access(u),
      this.db.many<{ id: string; name: string; code: string | null; responsible: string | null; responsible_name: string | null }>(
        `SELECT s.id::text, s.name, s.code, s.responsible_user_id::text AS responsible, r.full_name AS responsible_name
           FROM vault_sections s LEFT JOIN users r ON r.id = s.responsible_user_id WHERE s.tenant_id=$1 ORDER BY s.position, s.id`, [u.tenantId]),
      this.rows(u.tenantId), this.context(u.tenantId), this.boss(u), this.leftovers(u.tenantId),
    ]);
    const perm = (id: string) => a.perms.get(id) ?? NONE;
    const mine = left.filter((x) => perm(x.section).list);
    const change = new Map(mine.filter((x) => x.open).map((x) => [x.id, x.who]));
    return {
      enabled: true as const, owner: a.owner, canAddSection: boss, strict: this.strict(u.tenantId), afterLeave: mine.length > 0,
      sections: sections.filter((s) => perm(s.id).list).map((s) => ({
        id: s.id, name: s.name, code: s.code, can: perm(s.id), responsible: s.responsible ? { id: s.responsible, name: s.responsible_name } : null,
        canManage: a.owner || s.responsible === u.userId,
      })),
      items: rows.filter((r) => perm(r.section_id).list).map((r) => ({ ...this.view(r, ctx, perm(r.section_id)), changeAfter: change.get(r.id) ?? null })),
    };
  }

  /** Есть ли раздел в меню: выключен, не свой или прав нет — пункта нет. */
  async nav(u: AuthUser) {
    if (!this.enabled(u.tenantId) || !u.sessionId || u.role === 'client') return { visible: false };
    const a = await this.access(u).catch(() => null);
    return { visible: !!a && (a.owner || (await this.boss(u)) || [...a.perms.values()].some((p) => p.list)) };
  }

  private async item(u: AuthUser, id: string, need: keyof Perm): Promise<{ a: Access; r: ItemRow; perm: Perm }> {
    const a = await this.access(u);
    const [r] = await this.rows(u.tenantId, id);
    const perm = r ? a.perms.get(r.section_id) ?? NONE : NONE;
    if (!r || !perm.list) {
      if (r && need === 'reveal') await this.write(this.db, u, a.name, 'denied', r);
      throw AppException.notFound(NOT_FOUND);
    }
    if (!perm[need]) {
      if (need === 'reveal') await this.write(this.db, u, a.name, 'denied', r);
      throw AppException.forbidden(need === 'reveal' ? 'У вас нет права видеть пароли этого раздела' : 'У вас нет права менять доступы этого раздела');
    }
    return { a, r, perm };
  }

  async one(u: AuthUser, id: string) {
    const { r, perm } = await this.item(u, id, 'list');
    let note: string | null = null;
    if (r.note_enc) try { note = this.crypto.open(r.note_enc, u.tenantId, r.seal, 'note'); } catch { this.log.error(`заметка карточки ${r.id} не расшифровалась`); }
    const left = (await this.leftovers(u.tenantId)).find((x) => x.id === r.id && x.open);
    return { ...this.view(r, await this.context(u.tenantId), perm), note, changeAfter: left?.who ?? null };
  }

  // ───────────── пароль ─────────────

  /**
   * Подтверждён ли вход на этом устройстве. Номер сессии меняется при каждом обновлении токена,
   * поэтому ищем и у прежних номеров той же цепочки и переносим отметку на текущий.
   */
  private async unlocked(u: AuthUser): Promise<boolean> {
    const r = await this.db.one<{ session_id: string }>(
      `WITH RECURSIVE chain AS (
         SELECT id, 0 AS n FROM refresh_tokens WHERE id = $1::bigint AND user_id = $2::bigint
         UNION ALL SELECT p.id, c.n + 1 FROM refresh_tokens p JOIN chain c ON p.replaced_by = c.id WHERE c.n < 6 AND p.user_id = $2::bigint)
       SELECT v.session_id::text FROM vault_unlocks v JOIN chain c ON c.id = v.session_id
        WHERE v.user_id = $2::bigint AND v.last_used_at > now() - make_interval(mins => $3) LIMIT 1`, [u.sessionId, u.userId, IDLE_MIN]);
    if (r) await this.touch(u);
    return !!r;
  }

  private touch(u: AuthUser) {
    return this.db.query(`INSERT INTO vault_unlocks (session_id, user_id) VALUES ($1::bigint,$2::bigint) ON CONFLICT (session_id) DO UPDATE SET last_used_at = now()`, [u.sessionId, u.userId]);
  }

  async confirm(u: AuthUser, proof: { password?: string; code?: string }) {
    await this.access(u);
    const acc = await this.db.one<{ account_id: string | null }>(`SELECT account_id::text FROM users WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, u.userId]);
    if (!acc?.account_id) throw AppException.forbidden('Подтвердить вход не получилось: войдите в QEVO заново');
    await this.security.confirmIdentity(acc.account_id, proof);
    await this.touch(u);
    return { ok: true };
  }

  async reveal(u: AuthUser, id: string, how: 'show' | 'copy') {
    const { a, r } = await this.item(u, id, 'reveal');
    if (!(await this.unlocked(u))) throw new AppException('FORBIDDEN', 'Подтвердите, что это вы', { vaultConfirm: true });
    if (!r.password_enc) throw AppException.validation('Пароль не внесён');
    let value: string;
    try { value = this.crypto.open(r.password_enc, u.tenantId, r.seal, 'password'); } catch { throw AppException.conflict('Пароль не расшифровался — внесите его заново'); }
    // сначала запись, потом пароль: не записалось — не показали
    await this.write(this.db, u, a.name, how, r);
    return { password: value };
  }

  // ───────────── кому сказать (#5698, #5701) ─────────────

  /** Кто отвечает за разделы: ответственный, а не назначен или отключён — владельцы пространства. */
  async watchers(tenantId: string, sectionIds: string[]): Promise<Map<string, string[]>> {
    const [sec, owners] = await Promise.all([
      this.db.many<{ id: string; who: string | null }>(
        `SELECT s.id::text, u.id::text AS who FROM vault_sections s LEFT JOIN users u ON u.id=s.responsible_user_id AND u.is_active
          WHERE s.tenant_id=$1 AND s.id = ANY($2::bigint[])`, [tenantId, sectionIds]),
      this.owners(tenantId),
    ]);
    return new Map(sec.map((s) => [s.id, s.who ? [s.who] : owners]));
  }
  async owners(tenantId: string): Promise<string[]> {
    return (await this.db.many<{ id: string }>(
      `SELECT u.id::text FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND r.code='owner' AND u.is_active ORDER BY u.id`, [tenantId])).map((x) => x.id);
  }

  /** Только в QEVO (колокольчик и push), без Telegram и почты: названия доступов наружу не уходят. */
  async tell(tenantId: string, to: string[], m: { eventKey: string; title: string; body: string; path: string }) {
    for (const userId of to) await this.push.personal({ tenantId, userId, ...m, body: m.body.slice(0, 1000), toast: true });
  }

  /** Новый доступ или смена пароля. Самому себе не пишем; пароля и адресов в тексте нет. */
  async tellChange(u: { tenantId: string; userId: string }, who: string, id: string, what: 'new' | 'password') {
    try {
      const [r] = await this.rows(u.tenantId, id);
      if (!r) return;
      const to = ((await this.watchers(u.tenantId, [r.section_id])).get(r.section_id) ?? []).filter((x) => x !== String(u.userId));
      if (!to.length) return;
      const v = this.view(r, await this.context(u.tenantId), NONE);
      await this.tell(u.tenantId, to, {
        eventKey: what === 'new' ? 'vault.created' : 'vault.password', path: `/vault/${r.section_id}/${r.id}`,
        title: what === 'new' ? `Новый доступ: ${r.service}` : `Сменён пароль: ${r.service}`,
        body: `Кто внёс: ${who}. Владелец доступа: ${r.owner_name}. ${marksText(v.contacts)}.`,
      });
    } catch (e) { this.log.warn(`уведомление о доступе ${id}: ${(e as Error).message}`); }
  }

  // ───────────── карточка ─────────────

  private assertCompany(u: AuthUser, now: Contact[], was: Contact[], ctx: Ctx) {
    if (!this.strict(u.tenantId)) return;
    const bad = notCompany(now, was, ctx.company, ctx.people);
    if (bad) throw AppException.validation(bad.text, { field: bad.contact.kind, value: bad.contact.value, mark: bad.mark, companyOnly: true });
  }

  private async clean(u: AuthUser, p: ItemInput) {
    const contacts = (p.contacts ?? []).filter((c) => c.value.trim()).map((c): Contact => {
      if (c.kind === 'email' && !isMail(c.value)) throw AppException.validation(`Проверьте почту «${c.value.trim()}»`, { field: 'email' });
      if (c.kind === 'phone' && !phoneNorm(c.value)) throw AppException.validation(`Проверьте телефон «${c.value.trim()}»`, { field: 'phone' });
      return { kind: c.kind, value: c.kind === 'email' ? mailNorm(c.value) : c.value.trim(), isPersonal: !!(c.isPersonal || c.personalUserId), personalUserId: c.personalUserId ?? null };
    });
    const url = p.url?.trim() || null;
    // адрес открывается ссылкой: только http(s), чтобы в карточку не положили javascript:
    if (url && /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:\/\//i.test(url) && !/^[^/:]+:\d+/.test(url)) throw AppException.validation('Адрес входа должен начинаться с https://', { field: 'url' });
    const ids = [...new Set([p.ownerUserId, ...(p.userIds ?? []), ...contacts.map((c) => c.personalUserId)].filter((x): x is string => !!x).map(String))];
    const live = ids.length ? await this.db.many<{ id: string; is_active: boolean }>(
      `SELECT u.id::text, u.is_active FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND u.id = ANY($2::bigint[]) AND r.code <> 'client'`, [u.tenantId, ids]) : [];
    const known = new Map(live.map((x) => [x.id, x.is_active]));
    if (ids.some((x) => !known.has(x))) throw AppException.validation('Сотрудник не найден');
    return { contacts, url, active: (x: string) => known.get(x) === true };
  }

  private async fill(c: PoolClient, itemId: string, contacts: Contact[] | null, userIds: string[] | null) {
    if (contacts) {
      await c.query(`DELETE FROM vault_contacts WHERE item_id=$1`, [itemId]);
      for (const [i, x] of contacts.entries()) {
        await c.query(`INSERT INTO vault_contacts (item_id, kind, value, is_personal, personal_user_id, position) VALUES ($1,$2,$3,$4,$5,$6)`, [itemId, x.kind, x.value, !!x.isPersonal, x.personalUserId ?? null, i]);
      }
    }
    if (userIds) {
      await c.query(`DELETE FROM vault_item_users WHERE item_id=$1`, [itemId]);
      for (const x of new Set(userIds.map(String))) await c.query(`INSERT INTO vault_item_users (item_id, user_id) VALUES ($1,$2)`, [itemId, x]);
    }
  }

  async create(u: AuthUser, p: ItemInput) {
    const a = await this.access(u);
    const miss = [!p.service?.trim() && 'сервис', !p.sectionId && 'раздел', !p.ownerUserId && 'владелец доступа'].filter(Boolean);
    if (miss.length) throw AppException.validation(`Не хватает: ${miss.join(', ')}`, { missing: miss });
    if (!(a.perms.get(String(p.sectionId)) ?? NONE).edit) throw AppException.forbidden('У вас нет права добавлять доступы в этот раздел');
    const x = await this.clean(u, p);
    if (!x.active(String(p.ownerUserId)) || (p.userIds ?? []).some((id) => !x.active(String(id)))) throw AppException.validation('Выберите действующего сотрудника');
    this.assertCompany(u, some(...x.contacts, loginContact(p.login)), [], await this.context(u.tenantId));
    const seal = randomUUID();
    const id = await this.db.withTransaction(async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO vault_items (tenant_id, section_id, seal, service, url, login, password_enc, password_changed_at, note_enc, owner_user_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7::text,CASE WHEN $7::text IS NULL THEN NULL ELSE now() END,$8,$9,$10) RETURNING id::text`,
        [u.tenantId, p.sectionId, seal, p.service!.trim(), x.url, p.login?.trim() || null, p.password ? this.crypto.seal(p.password, u.tenantId, seal, 'password') : null,
          p.note?.trim() ? this.crypto.seal(p.note.trim(), u.tenantId, seal, 'note') : null, p.ownerUserId, u.userId]);
      await this.fill(c, r.rows[0].id, x.contacts, p.userIds ?? []);
      await this.write(c, u, a.name, 'create', { id: r.rows[0].id, service: p.service!.trim() });
      return r.rows[0].id;
    });
    void this.tellChange(u, a.name, id, 'new');
    return this.one(u, id);
  }

  async update(u: AuthUser, id: string, p: ItemInput) {
    const { a, r } = await this.item(u, id, 'edit');
    const x = await this.clean(u, p);
    if (p.service !== undefined && !p.service.trim()) throw AppException.validation('Не хватает: сервис', { missing: ['сервис'] });
    if (p.sectionId && p.sectionId !== r.section_id && !(a.perms.get(String(p.sectionId)) ?? NONE).edit) throw AppException.forbidden('У вас нет права добавлять доступы в этот раздел');
    if (p.ownerUserId && p.ownerUserId !== r.owner_user_id && !x.active(String(p.ownerUserId))) throw AppException.validation('Выберите действующего сотрудника');
    const ctx = await this.context(u.tenantId);
    this.assertCompany(u, some(...x.contacts, loginContact(p.login)), some(...(r.contacts ?? []), loginContact(r.login)), ctx);
    const oldNote = r.note_enc ? await Promise.resolve().then(() => this.crypto.open(r.note_enc!, u.tenantId, r.seal, 'note')).catch(() => null) : null;
    const changes: { field: string; to?: string | null }[] = [];
    const diff = (field: string, was: string | null, now: string | null | undefined, show = true) => {
      if (now !== undefined && (was ?? '') !== (now ?? '')) changes.push(show ? { field, to: now || null } : { field });
    };
    const list = (k: string, cs: { kind: string; value: string }[]) => cs.filter((c) => c.kind === k).map((c) => c.value).join(', ');
    diff('сервис', r.service, p.service?.trim());
    diff('адрес входа', r.url, p.url === undefined ? undefined : x.url);
    diff('логин', r.login, p.login === undefined ? undefined : p.login?.trim() || null);
    if (p.contacts) { diff('почта', list('email', r.contacts ?? []), list('email', x.contacts)); diff('телефон', list('phone', r.contacts ?? []), list('phone', x.contacts)); }
    if (p.ownerUserId) diff('владелец доступа', r.owner_name, ctx.people.byId.get(String(p.ownerUserId))?.name);
    if (p.userIds) diff('кто ещё пользуется', names(r.user_ids, ctx), names(p.userIds.map(String), ctx));
    diff('заметка', oldNote, p.note === undefined ? undefined : p.note?.trim() || null, false);
    if (p.sectionId && p.sectionId !== r.section_id) changes.push({ field: 'раздел' });
    if (p.password !== undefined) changes.push({ field: p.password ? 'пароль' : 'пароль убран' });
    await this.db.withTransaction(async (c) => {
      await c.query(
        `UPDATE vault_items SET section_id = coalesce($3::bigint, section_id), service = coalesce($4, service),
                url = CASE WHEN $5 THEN $6 ELSE url END, login = CASE WHEN $7 THEN $8 ELSE login END,
                note_enc = CASE WHEN $9 THEN $10 ELSE note_enc END, owner_user_id = coalesce($11::bigint, owner_user_id),
                password_enc = CASE WHEN $12 THEN $13::text ELSE password_enc END,
                password_changed_at = CASE WHEN NOT $12 THEN password_changed_at WHEN $13::text IS NULL THEN NULL ELSE now() END, updated_at = now()
          WHERE tenant_id=$1 AND id=$2::bigint`,
        [u.tenantId, id, p.sectionId ?? null, p.service?.trim() ?? null, p.url !== undefined, x.url, p.login !== undefined, p.login?.trim() || null,
          p.note !== undefined, p.note?.trim() ? this.crypto.seal(p.note.trim(), u.tenantId, r.seal, 'note') : null, p.ownerUserId ?? null,
          p.password !== undefined, p.password ? this.crypto.seal(p.password, u.tenantId, r.seal, 'password') : null]);
      await this.fill(c, id, p.contacts ? x.contacts : null, p.userIds ?? null);
      if (changes.length) await this.write(c, u, a.name, 'update', { id, service: p.service?.trim() || r.service }, { changes });
      if (p.password) await this.tick(c, id, 'password');
      if (p.contacts) {
        const marks = x.contacts.map((q) => ({ kind: q.kind, mark: markOf(q, ctx.company, ctx.people).mark }));
        for (const k of ['email', 'phone'] as const) if (marks.some((m) => m.kind === k) && marks.every((m) => m.kind !== k || m.mark === 'corporate')) await this.tick(c, id, k);
      }
    });
    if (p.password) void this.tellChange(u, a.name, id, 'password');
    return this.one(u, id);
  }

  /** Исправили в карточке — пункт чек-листа об этом отмечается сам. */
  private tick(c: PoolClient, itemId: string, action: string) {
    return c.query(`UPDATE task_checklist_items t SET is_done = TRUE FROM vault_checklist v WHERE v.checklist_item_id = t.id AND v.item_id = $1::bigint AND v.action = $2 AND NOT t.is_done`, [itemId, action]);
  }

  async changedToday(u: AuthUser, id: string) {
    const { a, r } = await this.item(u, id, 'edit');
    await this.db.withTransaction(async (c) => {
      await c.query(`UPDATE vault_items SET password_changed_at = now(), updated_at = now() WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, id]);
      await this.write(c, u, a.name, 'password_changed', r);
      await this.tick(c, id, 'password');
    });
    void this.tellChange(u, a.name, id, 'password');
    return this.one(u, id);
  }

  async remove(u: AuthUser, id: string) {
    const { a, r } = await this.item(u, id, 'edit');
    await this.db.withTransaction(async (c) => {
      // пароль и заметку стираем сразу, строка остаётся ради журнала
      await c.query(`UPDATE vault_items SET deleted_at = now(), password_enc = NULL, note_enc = NULL WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, id]);
      await this.write(c, u, a.name, 'delete', r);
    });
    return { deleted: true };
  }

  // ───────────── журнал ─────────────

  async journal(u: AuthUser, itemId?: string, before?: string) {
    if (itemId) await this.item(u, itemId, 'list');
    else if (!(await this.access(u)).owner) throw AppException.forbidden('Общий журнал видит владелец пространства');
    return this.db.many(
      `SELECT id::text, item_id::text AS "itemId", item_name AS "itemName", user_name AS "userName", action, details, at FROM vault_log
        WHERE tenant_id=$1 AND ($2::bigint IS NULL OR item_id=$2::bigint) AND ($3::bigint IS NULL OR id < $3::bigint) ORDER BY vault_log.id DESC LIMIT 100`, [u.tenantId, itemId ?? null, before ?? null]);
  }

  // ───────────── разделы и права ─────────────

  private async section(u: AuthUser, id: string) {
    const a = await this.access(u);
    const s = await this.db.one<{ id: string; name: string; responsible: string | null }>(
      `SELECT id::text, name, responsible_user_id::text AS responsible FROM vault_sections WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, id]);
    if (!s || !(a.perms.get(id) ?? NONE).list) throw AppException.notFound('Раздел не найден');
    if (!a.owner && s.responsible !== u.userId) throw AppException.forbidden('Разделом управляет владелец пространства или ответственный');
    return { a, s };
  }

  private uniq<T>(p: Promise<T>): Promise<T> {
    return p.catch((e) => { if ((e as { code?: string }).code === '23505') throw AppException.conflict('Раздел с таким названием уже есть'); throw e; });
  }

  async addSection(u: AuthUser, name: string) {
    const a = await this.access(u);
    if (!(await this.boss(u))) throw AppException.forbidden('Разделы добавляет руководитель');
    return this.uniq(this.db.withTransaction(async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO vault_sections (tenant_id, name, position, created_by, responsible_user_id)
         VALUES ($1,$2,(SELECT coalesce(max(position),0)+1 FROM vault_sections WHERE tenant_id=$1),$3,$3) RETURNING id::text`, [u.tenantId, name.trim(), u.userId]);
      await c.query(`INSERT INTO vault_grants (section_id, user_id, can_list, can_reveal, can_edit) VALUES ($1,$2,TRUE,TRUE,TRUE)`, [r.rows[0].id, u.userId]);
      await this.write(c, u, a.name, 'section_add', null, { section: name.trim() });
      return r.rows[0];
    }));
  }

  async renameSection(u: AuthUser, id: string, name: string) {
    const { a, s } = await this.section(u, id);
    await this.uniq(this.db.query(`UPDATE vault_sections SET name=$3 WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, id, name.trim()]));
    await this.write(this.db, u, a.name, 'section_rename', null, { section: s.name, to: name.trim() });
    return { ok: true };
  }

  async removeSection(u: AuthUser, id: string) {
    const { a, s } = await this.section(u, id);
    await this.db.withTransaction(async (c) => {
      const n = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM vault_items WHERE section_id=$1::bigint AND deleted_at IS NULL`, [id])).rows[0].n;
      if (n) throw AppException.conflict(`В разделе доступов: ${n}. Сначала перенесите их в другой раздел`);
      // удалённые карточки держат ссылку на раздел — убираем их (журнал от карточек не зависит)
      await c.query(`DELETE FROM vault_items WHERE section_id=$1::bigint AND deleted_at IS NOT NULL`, [id]);
      await c.query(`DELETE FROM vault_sections WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, id]);
      await this.write(c, u, a.name, 'section_delete', null, { section: s.name });
    });
    return { deleted: true };
  }

  async grants(u: AuthUser, id: string) {
    await this.section(u, id);
    return this.db.many(`SELECT user_id::text AS "userId", role, can_list AS list, can_reveal AS reveal, can_edit AS edit FROM vault_grants WHERE section_id=$1::bigint`, [id]);
  }

  async setGrant(u: AuthUser, id: string, who: { userId?: string; role?: 'manager' | 'member' }, want: Partial<Perm>) {
    const { a, s } = await this.section(u, id);
    if (!who.userId === !who.role) throw AppException.validation('Укажите человека или роль');
    let whom = who.role === 'manager' ? 'руководители' : 'сотрудники';
    if (who.userId) {
      const p = await this.db.one<{ full_name: string }>(
        `SELECT u.full_name FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND u.id=$2::bigint AND u.is_active AND r.code <> 'client'`, [u.tenantId, who.userId]);
      if (!p) throw AppException.validation('Сотрудник не найден');
      whom = p.full_name;
      if (s.responsible === who.userId) throw AppException.conflict('У ответственного за раздел всегда все права. Сначала назначьте другого');
    }
    const p = permOf(want);
    await this.db.withTransaction(async (c) => {
      await c.query(`DELETE FROM vault_grants WHERE section_id=$1::bigint AND (user_id=$2::bigint OR role=$3)`, [id, who.userId ?? null, who.role ?? null]);
      if (p.list) await c.query(`INSERT INTO vault_grants (section_id, user_id, role, can_list, can_reveal, can_edit) VALUES ($1,$2,$3,$4,$5,$6)`, [id, who.userId ?? null, who.role ?? null, p.list, p.reveal, p.edit]);
      await this.write(c, u, a.name, 'grant', null, { section: s.name, whom, ...p });
    });
    return this.grants(u, id);
  }

  async setResponsible(u: AuthUser, id: string, userId: string | null) {
    const { a, s } = await this.section(u, id);
    if (!a.owner) throw AppException.forbidden('Ответственного назначает владелец пространства');
    const p = userId ? await this.db.one<{ full_name: string }>(
      `SELECT u.full_name FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND u.id=$2::bigint AND u.is_active AND r.code <> 'client'`, [u.tenantId, userId]) : null;
    if (userId && !p) throw AppException.validation('Сотрудник не найден');
    await this.db.withTransaction(async (c) => {
      await c.query(`UPDATE vault_sections SET responsible_user_id=$2::bigint WHERE id=$1::bigint`, [id, userId]);
      if (userId) {
        await c.query(`DELETE FROM vault_grants WHERE section_id=$1::bigint AND user_id=$2::bigint`, [id, userId]);
        await c.query(`INSERT INTO vault_grants (section_id, user_id, can_list, can_reveal, can_edit) VALUES ($1,$2,TRUE,TRUE,TRUE)`, [id, userId]);
      }
      await this.write(c, u, a.name, 'responsible', null, { section: s.name, whom: p?.full_name ?? null });
    });
    return { ok: true };
  }

  // ───────────── что считать корпоративным ─────────────

  async company(u: AuthUser) {
    await this.access(u);
    if (!(await this.boss(u))) throw AppException.forbidden('Список компании ведёт руководитель');
    return this.db.many(`SELECT id::text, kind, value, label FROM vault_company_contacts WHERE tenant_id=$1 ORDER BY kind, value`, [u.tenantId]);
  }

  async addCompany(u: AuthUser, p: { kind: 'domain' | 'email' | 'phone'; value: string; label?: string | null }) {
    const a = await this.access(u);
    if (!(await this.boss(u))) throw AppException.forbidden('Список компании ведёт руководитель');
    const value = p.kind === 'domain' ? domainNorm(p.value) : p.kind === 'email' ? (isMail(p.value) ? mailNorm(p.value) : null) : phoneNorm(p.value);
    if (!value) throw AppException.validation(p.kind === 'domain' ? 'Проверьте домен, например romashka.ru' : p.kind === 'email' ? 'Проверьте адрес почты' : 'Проверьте номер телефона');
    if (p.kind === 'domain' && isPublicMail(value)) throw AppException.validation(`${value} — общий почтовый сервис. Внесите адрес общего ящика целиком`);
    await this.db.query(`INSERT INTO vault_company_contacts (tenant_id, kind, value, label, created_by) VALUES ($1,$2,$3,$4,$5)
                         ON CONFLICT (tenant_id, kind, value) DO UPDATE SET label = coalesce(EXCLUDED.label, vault_company_contacts.label)`, [u.tenantId, p.kind, value, p.label?.trim() || null, u.userId]);
    await this.write(this.db, u, a.name, 'company_add', null, { value });
    return this.company(u);
  }

  async removeCompany(u: AuthUser, id: string) {
    const a = await this.access(u);
    if (!(await this.boss(u))) throw AppException.forbidden('Список компании ведёт руководитель');
    const r = await this.db.one<{ value: string }>(`DELETE FROM vault_company_contacts WHERE tenant_id=$1 AND id=$2::bigint RETURNING value`, [u.tenantId, id]);
    if (r) await this.write(this.db, u, a.name, 'company_delete', null, { value: r.value });
    return this.company(u);
  }

  /** Пометка прямо при вводе, до сохранения. */
  async check(u: AuthUser, contacts: Contact[]) {
    await this.access(u);
    const ctx = await this.context(u.tenantId);
    return contacts.map((c) => (c.kind === 'email' ? isMail(c.value) : !!phoneNorm(c.value)) ? markOf(c, ctx.company, ctx.people) : null);
  }
}

/** Своё пространство платформы: QEVO TEAM (на английском сервере — своё). */
const home = () => process.env.PLATFORM_TENANT_ID?.trim() || '2';
const some = (...x: (Contact | null)[]): Contact[] => x.filter((c): c is Contact => !!c);
const names = (ids: string[], ctx: Ctx) => ids.map((x) => ctx.people.byId.get(x)?.name ?? '').filter(Boolean).sort().join(', ');
