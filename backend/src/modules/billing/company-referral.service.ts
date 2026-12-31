import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import {
  COMPANY_REFERRAL_KEY, COMPANY_REFERRAL_MONTHS, COMPANY_REFERRAL_OFF, CompanyReferralSetting, referralBlock, ReferralFacts, ReferralOutcome,
  setCompanyReferralLive, SHARED_MAIL,
} from './company-referral';
import { extendByMonths } from './billing.repository';

const REFRESH_MS = 60_000;

/** Приведённые компании: выключатель, кто засчитан, начисление месяца (#5755). */
@Injectable()
export class CompanyReferralService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('CompanyReferral');
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: DbService) {}

  onModuleInit(): void {
    void this.setting().catch(() => undefined);
    if (process.env.NODE_ENV === 'test') return;
    // процессов несколько: выключатель, нажатый в одном, остальные узнают за минуту
    this.timer = setInterval(() => void this.setting().catch(() => undefined), REFRESH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async setting(): Promise<CompanyReferralSetting> {
    const r = await this.db.one<{ value: CompanyReferralSetting }>(`SELECT value FROM platform_settings WHERE key = $1`, [COMPANY_REFERRAL_KEY]);
    const s = r?.value ?? COMPANY_REFERRAL_OFF;
    setCompanyReferralLive(!!s.on);
    return s;
  }

  /** Дата первого включения не меняется: с неё считаются регистрации по ссылке. */
  async setOn(on: boolean) {
    const was = await this.setting();
    await this.db.query(
      `INSERT INTO platform_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [COMPANY_REFERRAL_KEY, JSON.stringify({ on, at: was.at ?? (on ? new Date().toISOString() : null) })]);
    return this.console();
  }

  /** Для консоли владельца: включено ли и сколько уже засчитано. */
  async console() {
    const [s, n] = await Promise.all([this.setting(), this.db.one<{ granted: number }>(
      `SELECT count(*)::int AS granted FROM company_referrals r JOIN tenants t ON t.id = r.referrer_tenant_id WHERE r.outcome = 'granted' AND NOT t.is_test`)]);
    return { ...s, granted: n?.granted ?? 0 };
  }

  /** Действует ли новая акция у пространства: запущена для всех или пространство тестовое. */
  async activeFor(tenantId: string): Promise<boolean> {
    if ((await this.setting()).on) return true;
    return !!(await this.db.one(`SELECT 1 FROM tenants WHERE id = $1 AND is_test`, [tenantId]));
  }

  /**
   * Приведённые компании с тем, что о них известно. Засчитываются регистрации с даты запуска;
   * у тестовых пригласивших — все. Оплата — успешный платёж; тестовый (и срок, поставленный
   * в консоли) считается только у тестовой компании.
   */
  private facts(where: 'referrer' | 'company' | 'unsettled', id: string | null, since: string | null): Promise<ReferralFacts[]> {
    const cond = where === 'referrer' ? 'a.referrer_tenant_id = $1' : where === 'company' ? 'a.tenant_id = $1'
      : '$1::bigint IS NULL AND NOT EXISTS (SELECT 1 FROM company_referrals d WHERE d.company_tenant_id = t.id)';
    return this.db.many<ReferralFacts>(
      `WITH c AS (
         SELECT t.id, t.created_at, t.is_test, t.signup_ref, r.id AS ref_id, r.is_test AS ref_test,
                (EXISTS (SELECT 1 FROM billing_payments p WHERE p.tenant_id = t.id AND p.status = 'succeeded' AND (t.is_test OR NOT COALESCE(p.is_test, FALSE)))
                 OR (t.is_test AND EXISTS (SELECT 1 FROM tenant_subscriptions s WHERE s.tenant_id = t.id AND s.current_period_end IS NOT NULL))) AS paid
           FROM signup_attribution a JOIN tenants t ON t.id = a.tenant_id JOIN tenants r ON r.id = a.referrer_tenant_id
          WHERE ${cond} AND (r.is_test OR ($2::timestamptz IS NOT NULL AND a.signup_at >= $2::timestamptz))
       ), boss AS (
         SELECT c.id, u.account_id, split_part(lower(u.email), '@', 2) AS dom
           FROM c JOIN users u ON u.tenant_id = c.id JOIN roles ro ON ro.id = u.role_id AND ro.code IN ('owner', 'manager')
       )
       SELECT c.id::text AS company_id, c.ref_id::text AS referrer_id, c.is_test AS company_test, c.ref_test AS referrer_test,
              c.signup_ref IS NOT NULL AS partner, c.paid,
              EXISTS (SELECT 1 FROM boss b JOIN users m ON m.account_id = b.account_id AND m.tenant_id = c.ref_id
                        JOIN roles rm ON rm.id = m.role_id AND rm.code <> 'client' WHERE b.id = c.id) AS own_staff,
              EXISTS (SELECT 1 FROM boss b JOIN users m ON m.tenant_id = c.ref_id AND split_part(lower(m.email), '@', 2) = b.dom
                        JOIN roles rm ON rm.id = m.role_id AND rm.code <> 'client' WHERE b.id = c.id AND b.dom <> ALL($3::text[])) AS same_domain,
              EXISTS (SELECT 1 FROM boss b JOIN users m ON (m.account_id = b.account_id OR (b.dom <> ALL($3::text[]) AND split_part(lower(m.email), '@', 2) = b.dom))
                        JOIN tenants mt ON mt.id = m.tenant_id AND mt.created_at < c.created_at AND mt.id NOT IN (c.id, c.ref_id) AND (c.is_test OR NOT mt.is_test)
                        JOIN roles rm ON rm.id = m.role_id AND rm.code <> 'client' WHERE b.id = c.id) AS known
         FROM c ${where === 'unsettled' ? 'WHERE c.paid' : ''}`,
      [id, since, SHARED_MAIL]);
  }

  /** Ссылка, сколько компаний зарегистрировалось и оплатило. Ни названий, ни почт. */
  async stats(tenantId: string) {
    const s = await this.setting();
    const list = await this.facts('referrer', tenantId, s.at);
    const settled = await this.db.many<{ company_tenant_id: string; outcome: ReferralOutcome; settled_at: Date; granted_until: Date | null }>(
      `SELECT company_tenant_id::text, outcome, settled_at, granted_until FROM company_referrals WHERE referrer_tenant_id = $1 ORDER BY settled_at DESC`, [tenantId]);
    // засчитанную однажды не пересматриваем: у человека уже начислен месяц
    const done = new Set(settled.filter((r) => r.outcome === 'granted' || r.outcome === 'no_term').map((r) => r.company_tenant_id));
    const good = list.filter((f) => done.has(f.company_id) || !referralBlock(f));
    const granted = settled.filter((r) => r.outcome === 'granted');
    return {
      months: COMPANY_REFERRAL_MONTHS,
      registered: good.length, paid: good.filter((f) => f.paid).length, skipped: list.length - good.length,
      granted: granted.length, lastAt: granted[0]?.settled_at ?? null, lastUntil: granted[0]?.granted_until ?? null,
    };
  }

  /**
   * Подвести итог по оплатившим компаниям: одной (сразу после её оплаты) или всем, у кого
   * итога ещё нет. Возвращает тех, кому начислен месяц. Итог на компанию один — первичный
   * ключ и продление в одной транзакции.
   */
  async settle(companyId: string | null, trialDays: number): Promise<{ referrerId: string; companyId: string; until: Date; before: Date | null; paid: boolean }[]> {
    const s = await this.setting();
    const list = (await this.facts(companyId ? 'company' : 'unsettled', companyId, s.at)).filter((f) => f.paid && (s.on || f.referrer_test));
    const out: { referrerId: string; companyId: string; until: Date; before: Date | null; paid: boolean }[] = [];
    for (const f of list) {
      const block = referralBlock(f);
      const r = await this.db.withTransaction(async (c) => {
        const term = await c.query(
          `SELECT 1 FROM tenants t WHERE t.id = $1 AND NOT t.is_platform
              AND NOT EXISTS (SELECT 1 FROM tenant_subscriptions s WHERE s.tenant_id = t.id AND s.complimentary)`, [f.referrer_id]);
        const outcome: ReferralOutcome = block ?? (term.rowCount ? 'granted' : 'no_term');
        const ins = await c.query(
          `INSERT INTO company_referrals (company_tenant_id, referrer_tenant_id, outcome) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1`,
          [f.company_id, f.referrer_id, outcome]);
        if (!ins.rowCount || outcome !== 'granted') return null;
        const got = await extendByMonths(c, f.referrer_id, COMPANY_REFERRAL_MONTHS, trialDays);
        await c.query(`UPDATE company_referrals SET granted_until = $2 WHERE company_tenant_id = $1`, [f.company_id, got.until]);
        return got;
      }).catch((e) => { this.log.warn(`компания ${f.company_id}: ${(e as Error).message}`); return null; });
      if (r) out.push({ referrerId: f.referrer_id, companyId: f.company_id, ...r });
    }
    return out;
  }

  /** Ссылка сразу на регистрацию: своё пространство, а не вход в чужое. */
  linkOf(code: string): string {
    return `${(process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '')}/register?invite=${code}`;
  }
}
