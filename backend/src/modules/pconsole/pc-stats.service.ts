import { Injectable, Optional } from '@nestjs/common';
import { AppInstallsService } from '../app-installs/app-installs.service';
import { DbService } from '../../database/db.service';
import { effective, SubRow } from '../billing/billing-rules';
import { estimateCost } from '../ai/usage-catalog';
import { inLimitSql } from '../ai/own-initiative';
import { deltaPct, liftPct, Period, productWindows } from './pc-rules';

/**
 * Активность v1 (§5.2): человек что-то сделал сам — написал в чат или в задачу, поставил
 * задачу. Вход, «в сети» и автообновление не считаются. Список версионируется: меняем
 * правило — меняем номер, чтобы старые цифры не сравнивали с новыми молча.
 */
export const ACTIVITY_VERSION = 'v1: сообщение в чате, комментарий к задаче, новая задача';

/** Настоящие компании: без тестовых и без площадки вендора (§5.2). */
const REAL = `SELECT id, created_at FROM tenants WHERE NOT is_test AND NOT is_platform`;

interface Counts {
  users_new: number; users_total: number; verified_new: number; companies_new: number; companies_total: number;
  joined_invite: number; active_users: number; revenue_rub: number; payments: number; new_paying: number;
  support_new: number; installs_new: number; installs_active: number;
}

/**
 * Сводки для консоли владельца. Только агрегаты: ни текста сообщений, ни задач,
 * ни имён сотрудников компаний — консоль считает, а не читает.
 */
@Injectable()
export class PcStatsService {
  constructor(private readonly db: DbService, @Optional() private readonly installs?: AppInstallsService) {}

  private async counts(from: string, to: string, tz: string): Promise<Counts> {
    const r = await this.db.one<Counts>(
      `WITH b AS (SELECT ($1::date)::timestamp AT TIME ZONE $3::text AS lo, ($2::date)::timestamp AT TIME ZONE $3::text AS hi),
            rt AS (${REAL}),
            ra AS (SELECT DISTINCT u.account_id AS id FROM users u JOIN rt ON rt.id=u.tenant_id WHERE u.account_id IS NOT NULL)
       SELECT
         (SELECT count(*) FROM accounts a JOIN ra ON ra.id=a.id, b WHERE a.created_at >= b.lo AND a.created_at < b.hi)::int AS users_new,
         (SELECT count(*) FROM accounts a JOIN ra ON ra.id=a.id, b WHERE a.created_at < b.hi)::int AS users_total,
         (SELECT count(*) FROM accounts a JOIN ra ON ra.id=a.id, b WHERE a.email_verified_at >= b.lo AND a.email_verified_at < b.hi)::int AS verified_new,
         (SELECT count(*) FROM rt, b WHERE rt.created_at >= b.lo AND rt.created_at < b.hi)::int AS companies_new,
         (SELECT count(*) FROM rt, b WHERE rt.created_at < b.hi)::int AS companies_total,
         (SELECT count(*) FROM invites i JOIN rt ON rt.id=i.tenant_id, b WHERE i.accepted_at >= b.lo AND i.accepted_at < b.hi)::int AS joined_invite,
         (SELECT count(DISTINCT x.uid) FROM (
             SELECT m.author_id AS uid FROM chat_messages m JOIN rt ON rt.id=m.tenant_id, b
              WHERE m.created_at >= b.lo AND m.created_at < b.hi AND NOT m.is_ai
             UNION ALL
             SELECT c.author_id FROM task_comments c JOIN rt ON rt.id=c.tenant_id, b
              WHERE c.created_at >= b.lo AND c.created_at < b.hi AND NOT c.is_ai
             UNION ALL
             SELECT k.created_by FROM tasks k JOIN rt ON rt.id=k.tenant_id, b
              WHERE k.created_at >= b.lo AND k.created_at < b.hi
           ) x WHERE x.uid IS NOT NULL)::int AS active_users,
         (SELECT coalesce(sum(p.amount_rub), 0) FROM billing_payments p JOIN rt ON rt.id=p.tenant_id, b
           WHERE p.status='succeeded' AND NOT p.is_test AND p.paid_at >= b.lo AND p.paid_at < b.hi)::float8 AS revenue_rub,
         (SELECT count(*) FROM billing_payments p JOIN rt ON rt.id=p.tenant_id, b
           WHERE p.status='succeeded' AND NOT p.is_test AND p.paid_at >= b.lo AND p.paid_at < b.hi)::int AS payments,
         (SELECT count(*) FROM (SELECT tenant_id, min(paid_at) AS first FROM billing_payments WHERE status='succeeded' AND NOT is_test GROUP BY tenant_id) f
            JOIN rt ON rt.id=f.tenant_id, b WHERE f.first >= b.lo AND f.first < b.hi)::int AS new_paying,
         (SELECT count(*) FROM support_conversations s JOIN rt ON rt.id=s.tenant_id, b WHERE s.created_at >= b.lo AND s.created_at < b.hi)::int AS support_new,
         (SELECT count(*) FROM mobile_devices d JOIN rt ON rt.id=d.tenant_id, b WHERE d.created_at >= b.lo AND d.created_at < b.hi)::int AS installs_new,
         (SELECT count(DISTINCT d.device_uuid) FROM mobile_devices d JOIN rt ON rt.id=d.tenant_id, b
           WHERE d.last_seen_at >= b.lo AND d.last_seen_at < b.hi)::int AS installs_active`,
      [from, to, tz]);
    return r!;
  }

  /** Стоимость ИИ — по прайсу моделей (в базе она есть только у расшифровки), в долларах. */
  private async ai(from: string, to: string, tz: string) {
    const rows = await this.db.many<{ model: string; input: string; output: string; stored: string; calls: number }>(
      `WITH b AS (SELECT ($1::date)::timestamp AT TIME ZONE $3::text AS lo, ($2::date)::timestamp AT TIME ZONE $3::text AS hi)
       SELECT u.model, sum(u.input_tokens)::bigint AS input, sum(u.output_tokens)::bigint AS output,
              sum(coalesce(u.cost_estimate, 0))::float8 AS stored, count(*)::int AS calls
         FROM ai_usage u JOIN (${REAL}) rt ON rt.id=u.tenant_id, b
        WHERE u.created_at >= b.lo AND u.created_at < b.hi AND NOT u.cache_hit
        GROUP BY u.model`, [from, to, tz]);
    let usd = 0; let tokens = 0; let calls = 0;
    for (const r of rows) {
      const i = Number(r.input) || 0; const o = Number(r.output) || 0;
      usd += Number(r.stored) || estimateCost(r.model ?? '', i, o);
      tokens += i + o; calls += r.calls;
    }
    return { usd: Math.round(usd * 100) / 100, tokens, calls };
  }

  /** Подписки сейчас — тем же правилом, что и сама оплата: статус не хранится, а считается. */
  private async subscriptions() {
    const rows = await this.db.many<SubRow & { created_at: Date; has_row: boolean }>(
      `SELECT rt.created_at, s.tenant_id IS NOT NULL AS has_row, s.status, s.plan_code, s.trial_ends_at, s.current_period_end,
              coalesce(s.complimentary, false) AS complimentary
         FROM (${REAL}) rt LEFT JOIN tenant_subscriptions s ON s.tenant_id=rt.id`);
    const now = new Date();
    const out = { trial: 0, paying: 0, grace: 0, readOnly: 0, complimentary: 0 };
    for (const r of rows) {
      const e = effective(r.has_row ? r : null, new Date(r.created_at), now);
      if (e.complimentary) out.complimentary += 1;
      else if (e.status === 'TRIAL') out.trial += 1;
      else if (e.status === 'ACTIVE') out.paying += 1;
      else if (e.status === 'GRACE') out.grace += 1;
      else out.readOnly += 1;
    }
    return out;
  }

  /** Регистрации по дням (до трёх месяцев) или по месяцам — в отчётном поясе. */
  private async series(p: Period, tz: string) {
    const unit = p.days <= 93 ? 'day' : 'month';
    const rows = await this.db.many<{ bucket: string; users: number; companies: number }>(
      `WITH b AS (SELECT ($1::date)::timestamp AT TIME ZONE $3::text AS lo, ($2::date)::timestamp AT TIME ZONE $3::text AS hi),
            rt AS (${REAL}),
            ra AS (SELECT DISTINCT u.account_id AS id FROM users u JOIN rt ON rt.id=u.tenant_id WHERE u.account_id IS NOT NULL),
            ev AS (
              SELECT date_trunc($4::text, a.created_at AT TIME ZONE $3::text) AS bucket, 1 AS u, 0 AS c
                FROM accounts a JOIN ra ON ra.id=a.id, b WHERE a.created_at >= b.lo AND a.created_at < b.hi
              UNION ALL
              SELECT date_trunc($4::text, rt.created_at AT TIME ZONE $3::text), 0, 1
                FROM rt, b WHERE rt.created_at >= b.lo AND rt.created_at < b.hi)
       SELECT to_char(bucket, 'YYYY-MM-DD') AS bucket, sum(u)::int AS users, sum(c)::int AS companies
         FROM ev GROUP BY bucket ORDER BY bucket`, [p.from, p.to, tz, unit]);
    return { unit, points: rows };
  }

  async overview(p: Period, tz: string) {
    const [cur, prev, ai, prevAi, subs, series, apps] = await Promise.all([
      this.counts(p.from, p.to, tz), this.counts(p.prevFrom, p.prevTo, tz),
      this.ai(p.from, p.to, tz), this.ai(p.prevFrom, p.prevTo, tz),
      this.subscriptions(), this.series(p, tz),
      this.installs ? this.installs.stats(p.from, p.to, tz) : Promise.resolve(null),
    ]);
    const m = (cur: number, prev: number) => ({ value: cur, prev, deltaPct: deltaPct(cur, prev) });
    return {
      period: { from: p.from, toInclusive: dayBefore(p.to), days: p.days, tz, prevFrom: p.prevFrom, prevToInclusive: dayBefore(p.prevTo) },
      generatedAt: new Date().toISOString(),
      activityRule: ACTIVITY_VERSION,
      metrics: {
        usersNew: m(cur.users_new, prev.users_new),
        usersTotal: { value: cur.users_total },
        emailVerified: m(cur.verified_new, prev.verified_new),
        joinedByInvite: m(cur.joined_invite, prev.joined_invite),
        companiesNew: m(cur.companies_new, prev.companies_new),
        companiesTotal: { value: cur.companies_total },
        activeUsers: m(cur.active_users, prev.active_users),
        revenueRub: m(cur.revenue_rub, prev.revenue_rub),
        payments: m(cur.payments, prev.payments),
        newPaying: m(cur.new_paying, prev.new_paying),
        aiCostUsd: m(ai.usd, prevAi.usd),
        aiTokens: m(ai.tokens, prevAi.tokens),
        supportNew: m(cur.support_new, prev.support_new),
        installsNew: m(cur.installs_new, prev.installs_new),
        installsActive: m(cur.installs_active, prev.installs_active),
      },
      subscriptions: subs,
      series,
      /** Скачивания APK и запуски экземпляров (§5.3); null — источник ещё пуст: «нет данных». */
      apps,
      /** Чего пока нет в данных — показываем «нет данных», а не ноль (§5.3). */
      unavailable: ['refunds', 'storeInstalls'],
      sources: {
        installs: 'устройства Android по входу в аккаунт (mobile_devices); запуски экземпляров и скачивания APK — с 02.11',
        revenue: 'ЮKassa: подтверждённые платежи',
        aiCost: 'оценка по прайсу моделей, USD',
      },
    };
  }

  /**
   * Метрики ТЗ #4807, раздел 10 (цель +30% — гипотеза): «до» — две недели перед выкладкой,
   * «после» — до двух недель после. Только настоящие компании; клиенты не в счёт.
   */
  private async product(from: Date, to: Date) {
    const r = await this.db.one<Record<string, number | null>>(
      `WITH rt AS (${REAL}),
            nu AS (SELECT u.id, u.created_at,
                          (SELECT min(t.created_at) FROM tasks t WHERE t.created_by = u.id AND t.created_at >= u.created_at) AS first_task
                     FROM users u JOIN rt ON rt.id = u.tenant_id JOIN roles r ON r.id = u.role_id
                    WHERE r.code <> 'client' AND u.created_at >= $1::timestamptz AND u.created_at < $2::timestamptz),
            act AS (
              SELECT m.author_id AS uid, (m.created_at AT TIME ZONE 'UTC')::date AS d FROM chat_messages m JOIN rt ON rt.id = m.tenant_id
               WHERE NOT m.is_ai AND m.created_at >= $1::timestamptz - interval '7 days' AND m.created_at < $2::timestamptz + interval '8 days'
              UNION SELECT c.author_id, (c.created_at AT TIME ZONE 'UTC')::date FROM task_comments c JOIN rt ON rt.id = c.tenant_id
               WHERE NOT c.is_ai AND c.created_at >= $1::timestamptz - interval '7 days' AND c.created_at < $2::timestamptz + interval '8 days'
              UNION SELECT k.created_by, (k.created_at AT TIME ZONE 'UTC')::date FROM tasks k JOIN rt ON rt.id = k.tenant_id
               WHERE k.created_at >= $1::timestamptz - interval '7 days' AND k.created_at < $2::timestamptz + interval '8 days'),
            ai AS (SELECT DISTINCT a.user_id AS uid, (a.created_at AT TIME ZONE 'UTC')::date AS d FROM ai_actions a JOIN rt ON rt.id = a.tenant_id
                    WHERE a.kind IN ('nl_task', 'meeting_task') AND a.created_at >= $1::timestamptz AND a.created_at < $2::timestamptz),
            cohort AS (SELECT u.id, (u.created_at AT TIME ZONE 'UTC')::date AS d FROM users u JOIN rt ON rt.id = u.tenant_id JOIN roles r ON r.id = u.role_id
                        WHERE r.code <> 'client' AND u.created_at >= $1::timestamptz - interval '7 days' AND u.created_at < $2::timestamptz - interval '7 days')
       SELECT
         (SELECT count(*) FROM nu)::int AS new_users,
         (SELECT count(*) FROM nu WHERE first_task <= created_at + interval '10 minutes')::int AS task10,
         (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_task - created_at)) FROM nu WHERE first_task IS NOT NULL)::float8 AS ttft_sec,
         (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM h.decided_at - h.created_at) / 3600)
            FROM task_handoffs h JOIN rt ON rt.id = h.tenant_id WHERE h.decided_at >= $1::timestamptz AND h.decided_at < $2::timestamptz)::float8 AS decision_h,
         (SELECT count(*) FROM task_handoffs h JOIN rt ON rt.id = h.tenant_id WHERE h.decided_at >= $1::timestamptz AND h.decided_at < $2::timestamptz)::int AS decisions,
         (SELECT count(*) FROM (SELECT DISTINCT uid, d FROM act
            WHERE uid IS NOT NULL AND d >= ($1::timestamptz AT TIME ZONE 'UTC')::date AND d < ($2::timestamptz AT TIME ZONE 'UTC')::date) x)::int AS active_days,
         (SELECT count(*) FROM ai)::int AS ai_days,
         (SELECT count(*) FROM tenant_subscriptions s JOIN rt ON rt.id = s.tenant_id
           WHERE NOT s.complimentary AND s.trial_ends_at >= $1::timestamptz AND s.trial_ends_at < $2::timestamptz)::int AS trials_ended,
         (SELECT count(*) FROM tenant_subscriptions s JOIN rt ON rt.id = s.tenant_id
           WHERE NOT s.complimentary AND s.trial_ends_at >= $1::timestamptz AND s.trial_ends_at < $2::timestamptz
             AND EXISTS (SELECT 1 FROM billing_payments p WHERE p.tenant_id = s.tenant_id AND p.status = 'succeeded' AND NOT p.is_test))::int AS trials_paid,
         (SELECT count(*) FROM cohort)::int AS d7_cohort,
         (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM act WHERE act.uid = c.id AND act.d = c.d + 7))::int AS d7_back`,
      [from, to],
    );
    const n = (k: string) => Number(r?.[k] ?? 0);
    const share = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
    return {
      newUsers: n('new_users'),
      firstTask10mPct: share(n('task10'), n('new_users')),
      timeToFirstTaskSec: r?.ttft_sec == null ? null : Math.round(Number(r.ttft_sec)),
      decisionMedianH: r?.decision_h == null ? null : Math.round(Number(r.decision_h) * 10) / 10,
      decisions: n('decisions'),
      aiDaysPct: share(n('ai_days'), n('active_days')),
      trialsEnded: n('trials_ended'),
      trialToPaidPct: share(n('trials_paid'), n('trials_ended')),
      d7Cohort: n('d7_cohort'),
      d7Pct: share(n('d7_back'), n('d7_cohort')),
    };
  }

  async productMetrics(release: string) {
    const w = productWindows(release);
    const [before, after] = await Promise.all([this.product(w.before.from, w.before.to), this.product(w.after.from, w.after.to)]);
    type K = 'firstTask10mPct' | 'timeToFirstTaskSec' | 'decisionMedianH' | 'aiDaysPct' | 'trialToPaidPct' | 'd7Pct';
    const row = (key: K, label: string, unit: string, how: string, lowerIsBetter = false) => ({
      key, label, unit, how, before: before[key], after: after[key], liftPct: liftPct(before[key], after[key], lowerIsBetter), lowerIsBetter,
    });
    return {
      release, generatedAt: new Date().toISOString(),
      windows: { before: w.before, after: w.after, afterDays: w.afterDays },
      targetPct: 30,
      rows: [
        row('firstTask10mPct', 'Новые, создавшие задачу в первые 10 минут', '%', 'создание задачи в первые 10 минут / регистрации'),
        row('timeToFirstTaskSec', 'Время до первой задачи', 'с', 'медиана: от регистрации до первой своей задачи', true),
        row('decisionMedianH', 'От «Ждёт решения» до решения', 'ч', 'медиана: сдача результата → принято или возвращено', true),
        row('aiDaysPct', 'Дни с принятым действием ИИ', '%', 'дни человека с подтверждённым действием ИИ / его активные дни'),
        row('trialToPaidPct', 'Переход из пробного периода в оплату', '%', 'оплатившие / закончившие пробный период'),
        row('d7Pct', 'Возврат на 7-й день (D7)', '%', 'активны ровно через 7 дней после регистрации / зарегистрированные'),
      ],
      sample: {
        before: { newUsers: before.newUsers, decisions: before.decisions, trials: before.trialsEnded, d7Cohort: before.d7Cohort },
        after: { newUsers: after.newUsers, decisions: after.decisions, trials: after.trialsEnded, d7Cohort: after.d7Cohort },
      },
    };
  }

  /** Расход ИИ за текущий месяц (UTC) по компаниям: чей ключ и сколько. Без текстов запросов. */
  async aiMonth() {
    const rows = await this.db.many<{ tenant_id: string; name: string; is_test: boolean; own_key: boolean; model: string; input: string; output: string; stored: string; calls: number }>(
      `SELECT t.id::text AS tenant_id, t.name, t.is_test,
              (s.openai_key_enc IS NOT NULL OR s.anthropic_key_enc IS NOT NULL OR s.openrouter_key_enc IS NOT NULL OR s.kimi_key_enc IS NOT NULL) AS own_key,
              u.model, sum(u.input_tokens)::bigint AS input, sum(u.output_tokens)::bigint AS output,
              sum(coalesce(u.cost_estimate, 0))::float8 AS stored, count(*)::int AS calls
         FROM ai_usage u JOIN tenants t ON t.id=u.tenant_id LEFT JOIN ai_settings s ON s.tenant_id=u.tenant_id
        WHERE u.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AND NOT u.cache_hit
        GROUP BY t.id, t.name, t.is_test, own_key, u.model`);
    const by = new Map<string, { tenantId: string; name: string; isTest: boolean; ownKey: boolean; usd: number; tokens: number; calls: number }>();
    for (const r of rows) {
      const i = Number(r.input) || 0; const o = Number(r.output) || 0;
      const cur = by.get(r.tenant_id) ?? { tenantId: r.tenant_id, name: r.name, isTest: r.is_test, ownKey: !!r.own_key, usd: 0, tokens: 0, calls: 0 };
      cur.usd += Number(r.stored) || estimateCost(r.model ?? '', i, o);
      cur.tokens += i + o; cur.calls += r.calls;
      by.set(r.tenant_id, cur);
    }
    return [...by.values()].map((x) => ({ ...x, usd: Math.round(x.usd * 100) / 100 })).sort((a, b) => b.usd - a.usd);
  }

  // ── Компании ──
  tenants() {
    return this.db.many<{
      id: string; name: string; created_at: Date; is_test: boolean; is_platform: boolean; people: number;
      last_active: Date | null; plan_code: string | null; sub_status: string | null; complimentary: boolean | null;
      partner_code: string | null; signup: Record<string, unknown> | null;
      ai_token_limit: number | null; ai_used: number; trial_ends_at: Date; current_period_end: Date | null;
    }>(
      `SELECT t.id::text, t.name, t.created_at, t.is_test, t.is_platform,
              t.ai_token_limit::float8 AS ai_token_limit,
              -- #5478: расход месяца так же, как его считает лимит: с 1-го по Москве, без того, что QEVO делает сам (#5688)
              (SELECT COALESCE(sum(u.input_tokens + u.output_tokens), 0)::float8 FROM ai_usage u
                WHERE u.tenant_id=t.id AND ${inLimitSql('u.feature')}
                  AND u.created_at >= date_trunc('month', now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow') AS ai_used,
              (SELECT count(*) FROM users u WHERE u.tenant_id=t.id AND u.is_active)::int AS people,
              (SELECT max(u.last_seen_at) FROM users u WHERE u.tenant_id=t.id) AS last_active,
              s.plan_code, s.status AS sub_status, s.complimentary, s.current_period_end,
              COALESCE(s.trial_ends_at, t.trial_ends_at, t.created_at + interval '14 days') AS trial_ends_at,
              t.signup_ref AS partner_code, src.signup
         FROM tenants t LEFT JOIN tenant_subscriptions s ON s.tenant_id=t.id
         -- #5175: источник регистрации — метки последнего и первого касания; без IP, почты и cookie
         LEFT JOIN LATERAL (
           SELECT jsonb_build_object(
                    'signup_utm_source', a.signup_utm_source, 'signup_utm_medium', a.signup_utm_medium,
                    'signup_utm_campaign', a.signup_utm_campaign, 'signup_utm_content', a.signup_utm_content,
                    'signup_utm_term', a.signup_utm_term, 'signup_yclid', a.signup_yclid, 'signup_qv_go', a.signup_qv_go,
                    'signup_referrer_host', a.signup_referrer_host, 'signup_at', a.signup_at,
                    'first_touch', a.signup_first_touch, 'invited_by', a.referrer_tenant_id::text) AS signup
             FROM signup_attribution a WHERE a.tenant_id = t.id ORDER BY a.signup_at LIMIT 1) src ON true
        ORDER BY t.is_test, t.created_at DESC`);
  }

  async setTest(tenantId: string, isTest: boolean) {
    const r = await this.db.query(`UPDATE tenants SET is_test=$2 WHERE id=$1 AND NOT is_platform`, [tenantId, isTest]);
    return (r.rowCount ?? 0) > 0;
  }

  // ── Объявление для всех пользователей CRM (то же, что /platform/notice) ──
  notice() {
    return this.db.one<{ id: string; text: string; level: string; ends_at: Date }>(
      `SELECT id::text, text, level, ends_at FROM system_notices WHERE starts_at <= now() AND ends_at > now() ORDER BY id DESC LIMIT 1`);
  }

  async setNotice(text: string, minutes: number, level: 'info' | 'warn') {
    await this.clearNotice();
    return this.db.one<{ id: string; ends_at: Date }>(
      `INSERT INTO system_notices (text, level, ends_at) VALUES ($1, $2, now() + ($3::int * interval '1 minute')) RETURNING id::text, ends_at`,
      [text.trim(), level, minutes]);
  }

  async clearNotice() {
    await this.db.query(`UPDATE system_notices SET ends_at = now() WHERE ends_at > now()`);
  }
}

function dayBefore(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}
