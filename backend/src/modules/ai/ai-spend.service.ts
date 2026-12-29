import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';
import {
  daysLeft, lowMove, MoneyProvider, MONEY_PROVIDERS, normalizeSpend, PROVIDER_TITLE, providerOfModel, Purpose, purposeOf, PURPOSES, rowUsd, SeenBalance, SpendConfig, unknownTooLong,
} from './ai-spend-rules';
import { KIMI_BASE_URL } from './ai.provider';
import { AiSettingsService } from './ai-settings.service';
import { onMoneyError } from './money-errors';

const KEY = 'ai_spend';
const SEEN_KEY = 'ai_balance_kimi';
const TICK_MS = 10 * 60_000;
const MSK = 'Europe/Moscow';
/** Наш счёт: пространство платформы и компании без своих ключей. Чужой ключ — чужие деньги. */
const OURS = `(t.is_platform OR s.tenant_id IS NULL OR (s.openai_key_enc IS NULL AND s.anthropic_key_enc IS NULL
  AND s.openrouter_key_enc IS NULL AND s.kimi_key_enc IS NULL AND s.yandex_key_enc IS NULL))`;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

type AlertKind = 'low' | 'empty' | 'unknown';
/** usd — что показываем; leftUsd — на что опираемся в расчёте (у старой суммы вычтен расход с того времени). */
interface Balance { usd: number; leftUsd: number; source: 'provider' | 'manual'; at: string; stale: boolean }
const mskTime = (iso: string) => new Date(iso).toLocaleString('ru-RU', { timeZone: MSK, day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

interface UsageRow { day: string; model: string; feature: string; purpose: string | null; input: string; output: string; cached?: string | null; hour?: string | null; stored: number; calls: number }

/**
 * #5618: деньги у поставщиков ИИ. Расход за день и на что он ушёл, остаток, предупреждения
 * владельцам платформы («хватит на два дня», «деньги кончились») и дневной предел проверок.
 */
@Injectable()
export class AiSpendService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AiSpend');
  private timer: NodeJS.Timeout | null = null;
  private readonly seen = new Map<MoneyProvider, number>();

  constructor(private readonly db: DbService, private readonly settings: AiSettingsService) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    onMoneyError((p, key, msg) => { void this.onEmpty(p, key, msg).catch((e) => this.log.warn(`деньги кончились (${p}): ${(e as Error).message}`)); });
    if (!runsBackground()) return;
    this.timer = setInterval(() => { void this.tick().catch((e) => this.log.warn(`остатки поставщиков: ${(e as Error).message}`)); }, TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async config(): Promise<SpendConfig> {
    return normalizeSpend((await this.db.one<{ value: unknown }>(`SELECT value FROM platform_settings WHERE key=$1`, [KEY]))?.value);
  }

  async save(p: { checksDailyUsd?: number; balances?: Partial<Record<MoneyProvider, number | null>> }): Promise<SpendConfig> {
    const cfg = await this.config();
    if (p.checksDailyUsd !== undefined) cfg.checksDailyUsd = p.checksDailyUsd;
    for (const [k, v] of Object.entries(p.balances ?? {}) as [MoneyProvider, number | null][]) {
      if (v === null) delete cfg.balances[k]; else cfg.balances[k] = { usd: v, at: new Date().toISOString() };
    }
    await this.db.query(
      `INSERT INTO platform_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [KEY, JSON.stringify(cfg)]);
    return cfg;
  }

  // ── предел проверок ──

  async checksSpentUsd(): Promise<number> {
    const rows = await this.db.many<UsageRow>(
      `SELECT '' AS day, model, feature, purpose, sum(coalesce(real_input_tokens, input_tokens))::bigint AS input,
              sum(coalesce(real_output_tokens, output_tokens))::bigint AS output, sum(cached_tokens)::bigint AS cached, sum(cache_hour_tokens)::bigint AS hour, sum(coalesce(cost_estimate, 0))::float8 AS stored, count(*)::int AS calls
         FROM ai_usage WHERE purpose = 'check' AND created_at >= date_trunc('day', now() AT TIME ZONE '${MSK}') AT TIME ZONE '${MSK}'
        GROUP BY model, feature, purpose`);
    return r4(rows.reduce((s, r) => s + this.usd(r), 0));
  }

  /** Предел достигнут — проверка не запускается. Ответов людям это не касается. */
  async assertChecks(): Promise<void> {
    const { checksDailyUsd } = await this.config();
    const spent = await this.checksSpentUsd();
    if (spent >= checksDailyUsd) {
      throw AppException.conflict(
        `Дневной предел проверок исчерпан: $${spent.toFixed(2)} из $${checksDailyUsd.toFixed(2)}. Проверки включатся завтра (с 00:00 по Москве) или когда владелец поднимет предел в консоли, вкладка «ИИ». У людей бот работает.`,
        { reason: 'checks_limit' });
    }
  }

  // ── расход ──

  private usd(r: UsageRow): number { return rowUsd({ model: r.model, input: Number(r.input), output: Number(r.output), stored: Number(r.stored), cached: Number(r.cached ?? 0), hour: Number(r.hour ?? 0) }); }

  private rows(since: string, params: unknown[] = []): Promise<UsageRow[]> {
    return this.db.many<UsageRow>(
      `SELECT to_char(u.created_at AT TIME ZONE '${MSK}', 'YYYY-MM-DD') AS day, u.model, u.feature, u.purpose,
              sum(coalesce(u.real_input_tokens, u.input_tokens))::bigint AS input, sum(coalesce(u.real_output_tokens, u.output_tokens))::bigint AS output,
              sum(u.cached_tokens)::bigint AS cached, sum(u.cache_hour_tokens)::bigint AS hour,
              sum(coalesce(u.cost_estimate, 0))::float8 AS stored, count(*)::int AS calls
         FROM ai_usage u JOIN tenants t ON t.id = u.tenant_id LEFT JOIN ai_settings s ON s.tenant_id = u.tenant_id
        WHERE u.created_at >= ${since} AND NOT u.cache_hit AND ${OURS}
        GROUP BY 1, 2, 3, 4`, params);
  }

  /** Средний расход в день за последние трое суток. */
  private async perDay(): Promise<Map<MoneyProvider, number>> {
    const out = new Map<MoneyProvider, number>();
    for (const r of await this.rows(`now() - interval '3 days'`)) {
      const p = providerOfModel(r.model);
      if (p) out.set(p, (out.get(p) ?? 0) + this.usd(r) / 3);
    }
    return out;
  }

  /** Ключи нашего счёта: общие и пространства платформы. */
  private async ourKeys(): Promise<Record<MoneyProvider, string[]>> {
    const pid = await this.platformId();
    const own = pid ? await this.settings.resolve(pid).catch(() => null) : null;
    const g = this.settings.globalKeys();
    const pick = (...k: (string | null | undefined)[]) => [...new Set(k.filter((x): x is string => !!x))];
    return {
      openai: pick(own?.openaiKey, g.openaiKey), kimi: pick(own?.kimiKey, g.kimiKey), yandex: pick(own?.yandex?.key),
      anthropic: pick(own?.anthropicKey, g.anthropicKey), openrouter: pick(own?.openrouterKey, g.openrouterKey),
    };
  }
  private async platformId(): Promise<string | null> {
    return (await this.db.one<{ id: string }>(`SELECT id::text FROM tenants WHERE is_platform LIMIT 1`))?.id ?? null;
  }

  /** Остаток Kimi отдаёт сам (GET /users/me/balance); сеть или ключ подвели — null, не ноль. */
  private async kimiBalance(key: string | undefined): Promise<number | null> {
    if (!key) return null;
    try {
      const res = await fetch(`${KIMI_BASE_URL}/users/me/balance`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { data?: { available_balance?: unknown } };
      const n = j?.data?.available_balance;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('в ответе нет суммы');
      return n;
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause?.code;
      this.log.warn(`остаток Kimi не узнали: ${cause ?? (e as Error).message}`);
      return null;
    }
  }

  /**
   * #5672: последний известный остаток переживает обрыв связи и перезапуск.
   * Ответил — запоминаем сумму и время; нет — сумма остаётся, отмечается начало сбоя.
   */
  private async kimiSeen(key: string | undefined): Promise<SeenBalance | null> {
    if (!key) return null;
    const usd = await this.kimiBalance(key);
    const now = new Date().toISOString();
    const value: SeenBalance = usd === null ? { failSince: now } : { usd: r4(usd), at: now };
    const row = await this.db.one<{ value: SeenBalance }>(
      `INSERT INTO platform_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = ${usd === null ? 'EXCLUDED.value || platform_settings.value' : 'EXCLUDED.value'}, updated_at = now()
       RETURNING value`, [SEEN_KEY, JSON.stringify(value)]);
    return row?.value ?? value;
  }

  /** Остаток: у Kimi — от поставщика; у остальных — введённый владельцем минус расход с того времени. */
  private async balances(cfg: SpendConfig, seen: SeenBalance | null) {
    const out: Partial<Record<MoneyProvider, Balance>> = {};
    if (seen?.usd !== undefined && seen.at) {
      const stale = !!seen.failSince;
      const leftUsd = stale ? r4(seen.usd - await this.spentSince('kimi', seen.at)) : seen.usd;
      out.kimi = { usd: seen.usd, leftUsd, source: 'provider', at: seen.at, stale };
    }
    for (const p of MONEY_PROVIDERS) {
      const b = cfg.balances[p];
      if (out[p] || !b) continue;
      const usd = r4(b.usd - await this.spentSince(p, b.at));
      out[p] = { usd, leftUsd: usd, source: 'manual', at: b.at, stale: false };
    }
    return out;
  }
  private async spentSince(p: MoneyProvider, at: string): Promise<number> {
    return (await this.rows('$1::timestamptz', [at])).filter((r) => providerOfModel(r.model) === p).reduce((s, r) => s + this.usd(r), 0);
  }

  async view() {
    const [cfg, rows, perDay, keys, checksSpent, alerts] = await Promise.all([
      this.config(), this.rows(`(date_trunc('day', now() AT TIME ZONE '${MSK}') - interval '13 days') AT TIME ZONE '${MSK}'`), this.perDay(), this.ourKeys(), this.checksSpentUsd(),
      this.db.many<{ provider: string; kind: string; created_at: Date; closed_at: Date | null; recipients: unknown }>(
        `SELECT provider, kind, created_at, closed_at, recipients FROM ai_money_alerts ORDER BY created_at DESC LIMIT 20`),
    ]);
    const seen = await this.kimiSeen(keys.kimi[0]);
    const balance = await this.balances(cfg, seen);
    const days = new Map<string, Map<MoneyProvider, { usd: number; calls: number; tokens: number; by: Record<Purpose, number> }>>();
    for (const r of rows) {
      const p = providerOfModel(r.model);
      if (!p) continue;
      const day = days.get(r.day) ?? new Map();
      days.set(r.day, day);
      const c = day.get(p) ?? { usd: 0, calls: 0, tokens: 0, by: Object.fromEntries(PURPOSES.map((x) => [x, 0])) as Record<Purpose, number> };
      const usd = this.usd(r);
      c.usd += usd; c.calls += r.calls; c.tokens += Number(r.input) + Number(r.output); c.by[purposeOf(r.feature, r.purpose)] += usd;
      day.set(p, c);
    }
    return {
      checks: { limitUsd: cfg.checksDailyUsd, spentUsd: checksSpent },
      providers: MONEY_PROVIDERS.filter((p) => keys[p].length || perDay.has(p)).map((p) => {
        const b = balance[p] ?? null;
        const d = perDay.get(p) ?? 0;
        return {
          id: p, title: PROVIDER_TITLE[p], balance: b, perDayUsd: r4(d), daysLeft: b ? daysLeft(b.leftUsd, d) : null, priced: p !== 'yandex',
          /** остаток сообщает сам поставщик — вписывать его руками не нужно */
          auto: p === 'kimi',
        };
      }),
      days: [...days.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, m]) => ({
        day, providers: [...m.entries()].map(([p, c]) => ({
          id: p, title: PROVIDER_TITLE[p], usd: r4(c.usd), calls: c.calls, tokens: c.tokens,
          by: Object.fromEntries(PURPOSES.map((x) => [x, r4(c.by[x])])) as Record<Purpose, number>,
        })).sort((a, b) => b.usd - a.usd),
      })),
      alerts: alerts.map((a) => ({ ...a, title: PROVIDER_TITLE[a.provider as MoneyProvider] ?? a.provider })),
    };
  }

  // ── предупреждения ──

  async tick(): Promise<void> {
    const [cfg, perDay, keys] = await Promise.all([this.config(), this.perDay(), this.ourKeys()]);
    const seen = await this.kimiSeen(keys.kimi[0]);
    const balance = await this.balances(cfg, seen);
    const open = await this.db.many<{ id: string; provider: MoneyProvider; kind: string; created_at: Date }>(
      `SELECT id::text, provider, kind, created_at FROM ai_money_alerts WHERE closed_at IS NULL`);
    const close = (id: string) => this.db.query(`UPDATE ai_money_alerts SET closed_at=now() WHERE id=$1`, [id]);
    const unknown = open.find((a) => a.provider === 'kimi' && a.kind === 'unknown');
    if (unknown && !seen?.failSince) await close(unknown.id);
    else if (!unknown && unknownTooLong(seen)) await this.alert('kimi', 'unknown', { leftUsd: seen?.usd, at: seen?.at });
    for (const p of MONEY_PROVIDERS) {
      const b = balance[p];
      const live = b?.source === 'provider' && !b.stale;
      const empty = open.find((a) => a.provider === p && a.kind === 'empty');
      if (b && live && b.usd <= 0) {
        if (!empty) await this.alert(p, 'empty', { leftUsd: b.usd });
        continue;
      }
      if (empty) {
        // пополнили: остаток от поставщика больше нуля или модель снова отвечает
        const back = b && live ? b.usd > 0 : await this.answeredSince(p, empty.created_at);
        if (!back) continue;
        await close(empty.id);
      }
      if (!b) continue;
      const low = open.find((a) => a.provider === p && a.kind === 'low');
      const perDayUsd = perDay.get(p) ?? 0;
      const days = daysLeft(b.leftUsd, perDayUsd);
      const move = lowMove(days, !!low);
      if (move === 'open') await this.alert(p, 'low', { leftUsd: Math.max(0, b.leftUsd), perDayUsd, days, ...(b.stale ? { at: b.at } : {}) });
      // снимаем только по свежему остатку: во время сбоя расход падает, и запас кажется больше
      else if (move === 'close' && low && !b.stale) await close(low.id);
    }
  }

  /** Токены от поставщика есть только у настоящего ответа — по ним и видно, что счёт жив. */
  private async answeredSince(p: MoneyProvider, since: Date): Promise<boolean> {
    const rows = await this.db.many<{ model: string }>(
      `SELECT DISTINCT u.model FROM ai_usage u JOIN tenants t ON t.id = u.tenant_id LEFT JOIN ai_settings s ON s.tenant_id = u.tenant_id
        WHERE u.created_at > $1::timestamptz + interval '1 minute' AND u.real_input_tokens IS NOT NULL AND ${OURS}`, [since]);
    return rows.some((r) => providerOfModel(r.model) === p);
  }

  private async onEmpty(p: MoneyProvider, key: string, msg: string): Promise<void> {
    if (Date.now() - (this.seen.get(p) ?? 0) < 60_000) return;
    // свой ключ компании — её счёт, владельцев платформы не беспокоим
    if (!(await this.ourKeys())[p].includes(key)) return;
    this.seen.set(p, Date.now());
    await this.alert(p, 'empty', { message: msg.replace(/sk-[\w-]+|org-[\w-]+/g, '…').slice(0, 200) });
  }

  private async alert(p: MoneyProvider, kind: AlertKind, d: { leftUsd?: number; perDayUsd?: number; days?: number | null; message?: string; at?: string }): Promise<void> {
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO ai_money_alerts (provider, kind, details)
       SELECT $1::varchar, $2::varchar, $3::jsonb
        WHERE NOT EXISTS (SELECT 1 FROM ai_money_alerts WHERE provider=$1::varchar AND kind=$2::varchar AND created_at > now() - interval '3 hours')
       ON CONFLICT (provider, kind) WHERE closed_at IS NULL DO NOTHING RETURNING id::text`, [p, kind, JSON.stringify(d)]);
    if (!row) return;
    const name = PROVIDER_TITLE[p];
    const subject = kind === 'unknown' ? `QEVO: не удаётся узнать остаток на счёте ${name}`
      : kind === 'empty' ? `QEVO: на счёте ${name} кончились деньги` : `QEVO: денег на счёте ${name} — примерно на ${Math.max(1, Math.round(d.days ?? 0))} дн.`;
    const text = kind === 'unknown'
      ? `Больше часа не получается узнать остаток на счёте ${name}.${d.at ? ` Последний известный — $${(d.leftUsd ?? 0).toFixed(2)}, ${mskTime(d.at)} по Москве.` : ''} Проверьте счёт в кабинете ${name}: возможно, нет связи с поставщиком, и ИИ тоже не отвечает.`
      : kind === 'empty'
      ? `На счёте ${name} кончились деньги. Запросы идут к запасной модели, если она есть; иначе люди видят «ИИ сейчас недоступен». Пополните счёт ${name}.`
      : `На счёте ${name} осталось около $${(d.leftUsd ?? 0).toFixed(2)}, в день уходит около $${(d.perDayUsd ?? 0).toFixed(2)}. Пополните счёт, чтобы ИИ не остановился.${d.at ? ` Свежий остаток узнать не удалось: это расчёт от суммы на ${mskTime(d.at)} по Москве.` : ''}`;
    const to = await this.mailOwners(subject, text, `ai_money:${row.id}`);
    await this.db.query(`UPDATE ai_money_alerts SET recipients=$2::jsonb WHERE id=$1`, [row.id, JSON.stringify(to)]);
    this.log.warn(`${subject} — предупреждено владельцев: ${to.length}`);
  }

  /** Проверочное предупреждение из консоли: те же люди и тот же путь, что у настоящего. */
  async testAlert(): Promise<{ sent: number }> {
    const to = await this.mailOwners('QEVO: проверка предупреждения о деньгах ИИ',
      'Это проверка. Так придёт предупреждение, когда деньги у поставщика ИИ заканчиваются или закончились. Делать ничего не нужно.', `ai_money:test:${Math.floor(Date.now() / 60_000)}`);
    return { sent: to.length };
  }

  private async mailOwners(subject: string, text: string, key: string): Promise<string[]> {
    const pid = await this.platformId();
    if (!pid) return [];
    // у кого есть учётка в пространстве платформы — ещё и строка в колокольчике
    const staff = await this.db.many<{ id: string; email: string; full_name: string | null; user_id: string | null }>(
      `SELECT a.id::text, a.email, a.full_name, (SELECT u.id::text FROM users u WHERE u.tenant_id=$1 AND u.is_active AND lower(u.email)=lower(a.email) LIMIT 1) AS user_id
         FROM pc_accounts a WHERE a.status='active' AND 'owner' = ANY(a.roles)`, [pid]);
    const url = /qevo\.app/.test(process.env.APP_BASE_URL ?? '') ? 'https://owner.qevo.app' : 'https://owner.qevo.one';
    const to: string[] = [];
    for (const a of staff) {
      const ok = await this.db.query(
        `INSERT INTO mail_outbox (tenant_id, user_id, to_email, subject, body_text, body_html, event_key, dedup_key)
         VALUES ($1,$2,$3,$4,$5,$6,'ai.money',$7) ON CONFLICT (dedup_key) DO NOTHING`,
        [pid, a.user_id, a.email, subject, `${text}\n\nРасход и остаток: ${url} → «ИИ»`, `<p>${text}</p><p><a href="${url}">Расход и остаток — в консоли, вкладка «ИИ»</a></p>`, `${key}:${a.id}`],
      ).then(() => true, (e) => { this.log.warn(`письмо владельцу: ${(e as Error).message}`); return false; });
      if (ok) to.push(a.full_name ?? a.id);
    }
    return to;
  }
}
