import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { applyDiscount, discountActive, discountUntil, partnerCodeOf, PARTNER_DISCOUNT_PCT } from './partner-rules';

export interface PartnerDiscount { code: string; pct: number; until: string | null }

/** CSV для Excel: «;», кавычки, CRLF, BOM. Начало «=+-@» гасим апострофом — без формул. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

/**
 * #5039 (ТЗ сайта, п. 9 и 22): партнёрские коды, скидка клиентам партнёров, выгрузки для
 * расчёта с партнёрами и недельный отчёт по регистрациям. Имён, почты и телефонов в
 * выгрузках нет — только номера пространств и метки.
 */
@Injectable()
export class PartnersService {
  private readonly log = new Logger('Partners');
  constructor(private readonly db: DbService) {}

  /** Действительный код в том написании, как его выдали; неизвестный — null. */
  async resolve(raw: unknown): Promise<string | null> {
    const code = partnerCodeOf(raw);
    if (!code) return null;
    const row = await this.db.one<{ code: string }>(
      `SELECT code FROM partner_codes WHERE upper(code) = upper($1) AND is_active`, [code]);
    return row?.code ?? null;
  }

  /** Неизвестный код — регистрация идёт как обычно, в журнал — предупреждение с кодом. */
  warnUnknown(code: string, where: string): void {
    this.log.warn(`неизвестный партнёрский код «${code.slice(0, 80)}» (${where}) — регистрация без кода`);
  }

  /** Скидка пространства на оплату сейчас (null — не положена). */
  async discountFor(tenantId: string, now = new Date()): Promise<PartnerDiscount | null> {
    const row = await this.db.one<{ signup_ref: string | null; first_paid: Date | null }>(
      `SELECT t.signup_ref,
              (SELECT min(p.paid_at) FROM billing_payments p WHERE p.tenant_id = t.id AND p.status = 'succeeded' AND NOT p.is_test) AS first_paid
         FROM tenants t WHERE t.id = $1`, [tenantId]);
    if (!row?.signup_ref || !discountActive(row.signup_ref, row.first_paid, now)) return null;
    return { code: row.signup_ref, pct: PARTNER_DISCOUNT_PCT, until: discountUntil(row.first_paid)?.toISOString() ?? null };
  }

  /** Цена с учётом скидки партнёра — для создания платежа. */
  async price(tenantId: string, price: string): Promise<{ amount: string; before: string | null; discount: string | null; code: string | null }> {
    const d = await this.discountFor(tenantId);
    if (!d) return { amount: price, before: null, discount: null, code: null };
    const a = applyDiscount(price);
    return { amount: a.total, before: a.before, discount: a.discount, code: d.code };
  }

  // ── консоль владельца ──

  async list() {
    const rows = await this.db.many<{ code: string; partner_name: string; is_active: boolean; is_test: boolean; created_at: Date; signups: number; paid: number; first: Date | null }>(
      `WITH firsts AS (
         SELECT t.id, upper(t.signup_ref) AS ref, min(p.paid_at) AS first_paid
           FROM tenants t JOIN billing_payments p ON p.tenant_id = t.id AND p.status = 'succeeded' AND NOT p.is_test
          WHERE t.signup_ref IS NOT NULL GROUP BY t.id
       )
       SELECT c.code, c.partner_name, c.is_active, c.is_test, c.created_at,
              (SELECT count(*)::int FROM tenants t WHERE upper(t.signup_ref) = upper(c.code)) AS signups,
              (SELECT count(*)::int FROM firsts f WHERE f.ref = upper(c.code)) AS paid,
              (SELECT min(f.first_paid) FROM firsts f WHERE f.ref = upper(c.code)) AS first
         FROM partner_codes c ORDER BY c.created_at DESC`);
    return rows.map((r) => ({
      code: r.code, name: r.partner_name, active: r.is_active, test: r.is_test, createdAt: r.created_at,
      signups: r.signups, paidCompanies: r.paid, firstPaidAt: r.first ? new Date(r.first).toISOString() : null,
    }));
  }

  async create(raw: { code?: string; name?: string }) {
    const code = partnerCodeOf(raw.code);
    if (!code) throw AppException.validation('Код: латиница, цифры, «_» и «-», до 80 знаков');
    const name = String(raw.name ?? '').trim().slice(0, 160);
    if (!name) throw AppException.validation('Укажите партнёра — кому выдан код');
    const r = await this.db.one<{ code: string }>(
      `INSERT INTO partner_codes (code, partner_name) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING code`, [code, name]);
    if (!r) throw AppException.conflict('Такой код уже есть');
    return this.list();
  }

  async setActive(code: string, active: boolean) {
    await this.db.many(`UPDATE partner_codes SET is_active = $2 WHERE upper(code) = upper($1) RETURNING code`, [code, active]);
    return this.list();
  }

  /** По каждой оплате клиентов партнёров: пространство, код, дата, до скидки, скидка, поступило. */
  async paymentsCsv(from?: string, to?: string): Promise<string> {
    const rows = await this.db.many<{ tenant_id: string; code: string; paid_at: Date; before: string | null; discount: string | null; amount: string }>(
      `SELECT p.tenant_id::text, COALESCE(p.partner_code, t.signup_ref) AS code, p.paid_at,
              p.amount_before_rub::text AS before, p.discount_rub::text AS discount, p.amount_rub::text AS amount
         FROM billing_payments p JOIN tenants t ON t.id = p.tenant_id
        WHERE p.status = 'succeeded' AND NOT p.is_test AND COALESCE(p.partner_code, t.signup_ref) IS NOT NULL
          AND ($1::date IS NULL OR p.paid_at >= $1::date) AND ($2::date IS NULL OR p.paid_at < $2::date + 1)
        ORDER BY p.paid_at`, [from || null, to || null]);
    return toCsv([
      ['ID пространства', 'Код партнёра', 'Дата оплаты', 'Сумма до скидки, ₽', 'Скидка, ₽', 'Поступило, ₽'],
      ...rows.map((r) => [r.tenant_id, r.code, new Date(r.paid_at).toISOString().slice(0, 10), r.before ?? r.amount, r.discount ?? '0.00', r.amount]),
    ]);
  }

  /** По каждому партнёру: сколько компаний оплатили хотя бы раз и когда пришла первая оплата (#5201: ступени 25 % нет). */
  async partnersCsv(): Promise<string> {
    const list = await this.list();
    return toCsv([
      // #5039 (15.12): колонку даты первой оплаты (от неё раньше считали ступень 25 %) убрали — ступени нет
      ['Код партнёра', 'Партнёр', 'Регистраций', 'Сколько компаний оплатили хотя бы раз'],
      ...list.map((p) => [p.code, p.name, p.signups, p.paidCompanies]),
    ]);
  }

  /**
   * Недельный отчёт по регистрациям (п. 22.3): без имён, почты и телефонов. «Пространство
   * создано» — его назвали (не заглушка «Моё пространство»); приглашения — сколько отправили;
   * первая задача — есть ли в пространстве задача вне демо-проекта.
   */
  async signupsCsv(from?: string, to?: string): Promise<string> {
    const rows = await this.db.many<Record<string, string | null>>(
      `SELECT a.account_id::text AS id, to_char(a.signup_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD HH24:MI') AS at,
              a.signup_utm_source AS src, a.signup_utm_medium AS med, a.signup_utm_campaign AS camp,
              a.signup_utm_content AS cont, a.signup_utm_term AS term, a.signup_referrer_host AS host,
              a.signup_yclid AS yclid, a.signup_qv_go AS go, a.signup_first_touch->>'utm_source' AS ft_src,
              a.signup_first_touch->>'utm_campaign' AS ft_camp, a.signup_first_touch->>'qv_go' AS ft_go,
              CASE WHEN t.is_test THEN 'да' ELSE '' END AS test,
              COALESCE(a.partner_code, t.signup_ref) AS partner,
              CASE WHEN t.id IS NOT NULL AND t.name <> 'Моё пространство' THEN 'да' ELSE 'нет' END AS team,
              -- #5039: приглашение — письмо коллеге или ссылка-приглашение
              ((SELECT count(*) FROM invites i WHERE i.tenant_id = a.tenant_id)
               + (SELECT count(*) FROM invite_links l WHERE l.tenant_id = a.tenant_id))::text AS invites,
              CASE WHEN EXISTS (SELECT 1 FROM tasks x JOIN projects pr ON pr.id = x.project_id
                                 WHERE x.tenant_id = a.tenant_id AND NOT pr.is_demo) THEN 'да' ELSE 'нет' END AS first_task
         FROM signup_attribution a LEFT JOIN tenants t ON t.id = a.tenant_id
        WHERE ($1::date IS NULL OR a.signup_at >= $1::date) AND ($2::date IS NULL OR a.signup_at < $2::date + 1)
        ORDER BY a.signup_at`, [from || null, to || null]);
    return toCsv([
      ['ID', 'Дата регистрации', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'Домен источника', 'Код партнёра', 'Пространство создано', 'Приглашений отправлено', 'Первая задача',
        'yclid', 'qv_go', 'Первое касание: utm_source', 'Первое касание: utm_campaign', 'Первое касание: qv_go', 'Тестовая'],
      ...rows.map((r) => [r.id, r.at, r.src, r.med, r.camp, r.cont, r.term, r.host, r.partner, r.team, r.invites, r.first_task,
        r.yclid, r.go, r.ft_src, r.ft_camp, r.ft_go, r.test]),
    ]);
  }

  /**
   * #5175 (ТЗ v2, п. 1c-3): регистрации за период по источнику, кампании и короткой ссылке —
   * по последнему касанию. Компании с отметкой «тестовая» и площадка QEVO не считаются.
   */
  sources(from?: string, to?: string) {
    return this.db.many<{ source: string; campaign: string | null; go: string | null; signups: number; teams: number; paid: number }>(
      `SELECT a.signup_utm_source AS source, a.signup_utm_campaign AS campaign, a.signup_qv_go AS go,
              count(*)::int AS signups,
              (count(*) FILTER (WHERE t.name <> 'Моё пространство'))::int AS teams,
              (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM billing_payments p WHERE p.tenant_id = t.id AND p.status = 'succeeded' AND NOT p.is_test)))::int AS paid
         FROM signup_attribution a JOIN tenants t ON t.id = a.tenant_id
        WHERE NOT t.is_test AND NOT t.is_platform
          AND ($1::date IS NULL OR a.signup_at >= $1::date) AND ($2::date IS NULL OR a.signup_at < $2::date + 1)
        GROUP BY 1, 2, 3 ORDER BY 4 DESC, 1, 2, 3`, [from || null, to || null]);
  }

  async sourcesCsv(from?: string, to?: string): Promise<string> {
    const rows = await this.sources(from, to);
    return toCsv([
      ['utm_source', 'utm_campaign', 'qv_go', 'Регистраций', 'Пространство названо', 'Оплатили'],
      ...rows.map((r) => [r.source, r.campaign, r.go, r.signups, r.teams, r.paid]),
    ]);
  }

  /**
   * Офлайн-конверсии Метрики (#5080 п. 1c-4): регистрации и созданные пространства с yclid — Директ
   * видит их, даже если в приложении не нажали «Принять». Метрика берёт визиты не старше 21 дня.
   * `onlyUnsent` — для автозагрузки: только то, что ещё не уходило.
   */
  async offlineRows(days = 21, onlyUnsent = false) {
    return this.db.many<{ id: string; yclid: string; target: string; ts: string }>(
      `SELECT a.tenant_id::text || ':r' AS id, a.signup_yclid AS yclid, 'registration_complete' AS target, extract(epoch FROM a.signup_at)::bigint::text AS ts
         FROM signup_attribution a JOIN tenants t ON t.id = a.tenant_id
        WHERE a.signup_yclid IS NOT NULL AND a.signup_at > now() - make_interval(days => $1::int) AND NOT t.is_test
          AND (NOT $2::boolean OR a.conv_registration_sent_at IS NULL)
       UNION ALL
       SELECT a.tenant_id::text || ':t', a.signup_yclid, 'team_created', extract(epoch FROM a.team_created_at)::bigint::text
         FROM signup_attribution a JOIN tenants t ON t.id = a.tenant_id
        WHERE a.signup_yclid IS NOT NULL AND a.team_created_at > now() - make_interval(days => $1::int) AND NOT t.is_test
          AND (NOT $2::boolean OR a.conv_team_sent_at IS NULL)
       ORDER BY 4`, [Math.min(21, Math.max(1, Math.round(days))), onlyUnsent]);
  }

  /**
   * #5039 п. 1b: «Офлайн-конверсии Метрики за сутки (CSV)» — ровно ClientId, Target, DateTime.
   * Target = registration_complete, DateTime — Unix-время регистрации; без ClientID в файл не попадает.
   */
  async offlineCsv(days = 1): Promise<string> {
    const rows = await this.db.many<{ cid: string; ts: string }>(
      `SELECT a.signup_ym_client_id AS cid, extract(epoch FROM a.signup_at)::bigint::text AS ts
         FROM signup_attribution a JOIN tenants t ON t.id = a.tenant_id
        WHERE a.signup_ym_client_id IS NOT NULL AND NOT t.is_test
          AND a.signup_at > now() - make_interval(days => $1::int)
        ORDER BY a.signup_at`, [Math.min(21, Math.max(1, Math.round(days)))]);
    return ['ClientId,Target,DateTime', ...rows.map((r) => `${r.cid},registration_complete,${r.ts}`)].join('\n') + '\n';
  }

  /** Отметить отправленное, чтобы автозагрузка не слала одно и то же. */
  async markOfflineSent(ids: string[]): Promise<void> {
    const reg = ids.filter((x) => x.endsWith(':r')).map((x) => x.split(':')[0]);
    const team = ids.filter((x) => x.endsWith(':t')).map((x) => x.split(':')[0]);
    if (reg.length) await this.db.query(`UPDATE signup_attribution SET conv_registration_sent_at = now() WHERE tenant_id = ANY($1::bigint[])`, [reg]);
    if (team.length) await this.db.query(`UPDATE signup_attribution SET conv_team_sent_at = now() WHERE tenant_id = ANY($1::bigint[])`, [team]);
  }
}
