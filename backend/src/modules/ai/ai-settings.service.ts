import { sharedSecret } from '../shared-secrets/secrets-registry';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { AiGuardService } from './ai-guard.service';
import { IntegrationCryptoService } from '../integrations/crypto.service';
import { KIMI_BASE_URL, KIMI_DEFAULT_MODEL, KIMI_FALLBACK_MODELS, isRetiredModel, liveModel, OPENAI_BACKUP_MODEL, OPENAI_DEFAULT_MODEL, YANDEX_BASE_URL, YANDEX_KNOWN_MODELS, YANDEX_PREFIX } from './ai.provider';
import { inLimitSql } from './own-initiative';
import { careReplyTo } from '../auth/care-letters';
import { limit90Letter } from './limit-letter';
import { limitAlert, TRIAL_DAYS_DEFAULT, TRIAL_TOKENS_DEFAULT, trialVerdict, TrialVerdict } from './ai-trial';

/** Решение «можно ли общим ключом» живёт минуту: считать токены на каждый вызов модели незачем. */
const TRIAL_CACHE_MS = 60_000;

export interface ResolvedAi {
  openaiKey?: string;
  anthropicKey?: string;
  openrouterKey?: string;
  /** Kimi (Moonshot AI): с ним вся текстовая работа ИИ идёт через Kimi (19.10). */
  kimiKey?: string;
  /** Yandex AI Studio (16.11): ключ и каталог — модели на выбор и запасной путь. */
  yandex?: { key: string; folder: string } | null;
  brainModel?: string;
  source: 'tenant' | 'global' | 'none';
}

/** Есть ли у компании свой ключ ИИ — любой из провайдеров. */
const ownKey = (r: any) => !!(r?.openai_key_enc || r?.anthropic_key_enc || r?.openrouter_key_enc || r?.kimi_key_enc || r?.yandex_key_enc);

/** Бесплатные модели OpenRouter — фолбэк, если их список не отдался (id меняются со временем). */
const OPENROUTER_FREE_FALLBACK = [
  'deepseek/deepseek-chat-v3-0324:free',
  'google/gemini-2.0-flash-exp:free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'mistralai/mistral-small-3.1-24b-instruct:free',
  'qwen/qwen-2.5-72b-instruct:free',
];

/** BYOK: ключи ИИ на арендатора (шифрованные в БД). Приоритет — ключ арендатора, иначе глобальный .env. */
@Injectable()
export class AiSettingsService implements OnModuleInit {
  private readonly log = new Logger('AiSettings');
  // Общие ключи — из реестра консоли владельца (§5.6, 0226), без него — из .env.
  // Геттеры, а не поля: замена ключа в консоли доходит без перезапуска API.
  // #4779: и там пусто — ключи самой площадки (её «Интеграции → ИИ»), см. ai-trial.ts.
  private get globalOpenai() { return sharedSecret('OPENAI_API_KEY') || this.platform.openai; }
  private get globalAnthropic() { return sharedSecret('ANTHROPIC_API_KEY') || this.platform.anthropic; }
  private get globalOpenrouter() { return sharedSecret('OPENROUTER_API_KEY') || this.platform.openrouter; }
  private get globalKimi() { return sharedSecret('KIMI_API_KEY') || this.platform.kimi; }
  /** Ключи площадки вендора — перечитываются раз в 5 минут (смена ключа в её настройках). */
  private platform: { openai?: string; anthropic?: string; openrouter?: string; kimi?: string; at: number } = { at: 0 };
  private readonly globalBrainModel?: string;
  private readonly trialDays: number;
  private readonly trialTokens: number;
  private readonly trialCache = new Map<string, { at: number; v: TrialVerdict }>();

  constructor(
    private readonly db: DbService,
    private readonly crypto: IntegrationCryptoService,
    config: ConfigService,
    private readonly guard: AiGuardService,
  ) {
    this.globalBrainModel = config.get<string>('AI_BRAIN_MODEL');
    this.trialDays = Number(config.get('AI_TRIAL_DAYS') ?? TRIAL_DAYS_DEFAULT) || TRIAL_DAYS_DEFAULT;
    this.trialTokens = Number(config.get('AI_TRIAL_TOKENS') ?? TRIAL_TOKENS_DEFAULT) || TRIAL_TOKENS_DEFAULT;
  }

  async onModuleInit(): Promise<void> {
    await this.loadPlatformKeys().catch((e) => this.log.warn(`ключи площадки: ${(e as Error).message}`));
  }

  /** Ключи ИИ площадки вендора как общий ключ (#4779): без них у новых пространств ИИ молчал. */
  private async loadPlatformKeys(): Promise<void> {
    if (Date.now() - this.platform.at < 5 * 60_000) return;
    const r = await this.db.one<any>(
      `SELECT a.* FROM ai_settings a JOIN tenants t ON t.id = a.tenant_id WHERE t.is_platform ORDER BY t.id LIMIT 1`,
    );
    const dec = (enc?: string | null) => { try { return enc ? this.crypto.decrypt(enc) : undefined; } catch { return undefined; } };
    this.platform = {
      openai: dec(r?.openai_key_enc), anthropic: dec(r?.anthropic_key_enc),
      openrouter: dec(r?.openrouter_key_enc), kimi: dec(r?.kimi_key_enc), at: Date.now(),
    };
  }

  /** #5478: свой лимит пространства из консоли владельца; null — общий. */
  async setTokenLimit(tenantId: string, tokens: number | null): Promise<boolean> {
    const r = await this.db.query(`UPDATE tenants SET ai_token_limit=$2 WHERE id=$1`, [tenantId, tokens]);
    this.trialCache.delete(String(tenantId));
    return (r.rowCount ?? 0) > 0;
  }

  /** Общий лимит сервера — для подписи в консоли. */
  get defaultTokenLimit(): number { return this.trialTokens; }

  /**
   * Пробный ИИ общим ключом (#4624, см. ai-trial.ts): площадке вендора — всегда, новой
   * организации — две недели и до лимита токенов. `fresh` — не брать из минутного кэша.
   */
  async trial(tenantId: string, fresh = false): Promise<TrialVerdict> {
    const hit = this.trialCache.get(tenantId);
    if (!fresh && hit && Date.now() - hit.at < TRIAL_CACHE_MS) return hit.v;
    await this.loadPlatformKeys().catch(() => undefined);
    const r = await this.db.one<{
      is_platform: boolean; created_at: Date; status: string | null; started_at: Date | null; trial_ends_at: Date | null;
      ai_token_limit: string | null;
    }>(
      `SELECT t.is_platform, t.created_at, p.status, p.started_at, p.trial_ends_at, t.ai_token_limit
         FROM tenants t LEFT JOIN tenant_ai_plans p ON p.tenant_id = t.id WHERE t.id = $1`,
      [tenantId],
    );
    const planTrial = r?.status === 'TRIAL' && r.started_at && r.trial_ends_at
      ? { startedAt: new Date(r.started_at), endsAt: new Date(r.trial_ends_at) } : null;
    const created = r ? new Date(r.created_at) : new Date(0);
    // #5478: у пространства может быть свой лимит (премиум) — его ставит владелец в консоли
    const limit = Number(r?.ai_token_limit) > 0 ? Number(r!.ai_token_limit) : this.trialTokens;
    const pre = trialVerdict({ isPlatform: !!r?.is_platform, tenantCreatedAt: created, planTrial, tokensUsed: 0 }, new Date(), this.trialDays, limit);
    // токены месяца: у площадки — незачем, у остальных — лимит 1 млн в месяц (#4779)
    let used = 0;
    if (pre.reason !== 'platform') {
      const u = await this.db.one<{ n: string }>(
        // #5478, #5688: то, что QEVO делает сам (фоновый помощник, наша справка, утренний бриф), в лимит не идёт
        `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::text AS n FROM ai_usage
          WHERE tenant_id = $1 AND created_at >= $2 AND ${inLimitSql()}`,
        [tenantId, pre.windowStart],
      );
      used = Number(u?.n ?? 0);
    }
    const v = trialVerdict({ isPlatform: !!r?.is_platform, tenantCreatedAt: created, planTrial, tokensUsed: used }, new Date(), this.trialDays, limit);
    await this.alertLimit(tenantId, v).catch(() => undefined);
    this.trialCache.set(tenantId, { at: Date.now(), v });
    if (this.trialCache.size > 5000) this.trialCache.clear();
    return v;
  }

  /**
   * Письмо владельцам при 80% и 100% месячного лимита (#4779, п. 6.6): один раз за месяц
   * на порог (dedup в очереди писем), копия уходит в Telegram и центр уведомлений.
   * Только если ИИ идёт общим ключом — со своим ключом лимита нет.
   */
  /**
   * Лимит ИИ на 80, 90 и 100 %: кому сказать. #5705: кто ни разу не вошёл, писем о лимите не получает.
   *
   * #5483: раньше письмо получали только владельцы пространства. Теперь ещё создатель
   * пространства и тот, кто платил (последняя успешная оплата), — письмом (оно же строка в колокольчике и push),
   * а владельцы платформы — письмом и строкой в консоли (owner.qevo.one → «Компании»).
   * Строка журнала ai_limit_alerts заводится первой: есть уже — значит, всё отправлено.
   */
  private async alertLimit(tenantId: string, v: TrialVerdict): Promise<void> {
    const level = limitAlert(v.tokensUsed, v.tokensLimit);
    if (!level || v.reason === 'platform' || !v.tokensLimit) return;
    const own = await this.db.one<{ n: number }>(
      `SELECT 1 AS n FROM ai_settings WHERE tenant_id=$1
          AND (openai_key_enc IS NOT NULL OR anthropic_key_enc IS NOT NULL OR openrouter_key_enc IS NOT NULL OR kimi_key_enc IS NOT NULL OR yandex_key_enc IS NOT NULL)`, [tenantId]);
    if (own) return;
    // месяц по Москве: окно начинается в 21:00 UTC последнего дня прошлого месяца
    const month = new Date(v.windowStart.getTime() + 3 * 3600_000).toISOString().slice(0, 7);
    const alert = await this.db.one<{ id: string }>(
      `INSERT INTO ai_limit_alerts (tenant_id, month, level, tokens_used, tokens_limit)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, month, level) DO NOTHING RETURNING id::text`,
      [tenantId, month, level, Math.round(v.tokensUsed), v.tokensLimit]);
    if (!alert) return;

    const fmt = (n: number) => Math.round(n).toLocaleString('ru-RU');
    const reset = v.endsAt ? v.endsAt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' }) : '';
    const subject = level === 100 ? 'Лимит ИИ закончился' : 'Израсходовано 80% лимита ИИ';
    const text = level === 100
      // #5194 п. 11: текст как в «Лимиты ИИ»
      ? `Лимит ИИ на этот месяц закончился. Подключите свой ключ нейросети и оплачивайте её напрямую. Токены сверх лимита идут с вашего ключа, подписка QEVO не меняется. Без ключа ИИ-функции остановятся до ${reset}, остальной QEVO работает. Ключ подключается в «Настройки → Интеграции → ИИ».`
      : `Пространство израсходовало ${fmt(v.tokensUsed)} из ${fmt(v.tokensLimit)} токенов ИИ этого месяца. Лимит обновится ${reset}. Чтобы ИИ не остановился, можно заранее подключить ключ Kimi в «Настройки → Интеграции → ИИ».`;

    // владельцы + создатель (первый в пространстве) + плательщик (последняя успешная оплата)
    const people = await this.db.many<{ id: string; email: string; full_name: string | null; why: string }>(
      `SELECT DISTINCT ON (u.id) u.id::text, u.email, u.full_name, x.why
         FROM (
           SELECT u.id, 'владелец' AS why, 1 AS ord FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND r.code='owner'
           UNION ALL
           SELECT id, 'создатель', 0 FROM (SELECT id FROM users WHERE tenant_id=$1 ORDER BY created_at, id LIMIT 1) c
           UNION ALL
           SELECT created_by, 'плательщик', 2 FROM (SELECT created_by FROM billing_payments
             WHERE tenant_id=$1 AND status='succeeded' AND created_by IS NOT NULL ORDER BY paid_at DESC NULLS LAST, id DESC LIMIT 1) p
         ) x JOIN users u ON u.id=x.id
        WHERE u.is_active AND u.email IS NOT NULL
          AND (u.last_seen_at IS NOT NULL OR EXISTS (SELECT 1 FROM refresh_tokens rt WHERE rt.user_id=u.id))
        ORDER BY u.id, x.ord`, [tenantId]);
    // письмо с адресатом само кладёт строку в колокольчик и шлёт push (PushService.deliver);
    // ссылка в тексте — её адрес: нажал — открылся «Лимиты ИИ»
    const link = `${(process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '')}/settings/ai-plan`;
    const t = await this.db.one<{ name: string; is_test: boolean }>(`SELECT name, is_test FROM tenants WHERE id=$1`, [tenantId]).catch(() => null);
    for (const o of people) {
      const mail = level === 90
        ? limit90Letter({ name: o.full_name, email: o.email, space: t?.name ?? '', used: fmt(v.tokensUsed), limit: fmt(v.tokensLimit) })
        : { subject, text: `${text}\n\nЛимиты ИИ: ${link}`, html: `<p>${text}</p><p><a href="${link}">Открыть «Лимиты ИИ»</a></p>` };
      await this.db.query(
        `INSERT INTO mail_outbox (tenant_id, user_id, to_email, subject, body_text, body_html, event_key, dedup_key, reply_to)
         VALUES ($1,$2,$3,$4,$5,$6,'ai.limit',$7,$8) ON CONFLICT (dedup_key) DO NOTHING`,
        [tenantId, o.id, o.email, mail.subject, mail.text, mail.html, `ai_limit:${tenantId}:${o.id}:${month}:${level}`, level === 90 ? careReplyTo() : null],
      ).catch(() => undefined);
    }
    const recipients = people.map((p) => ({ userId: p.id, name: p.full_name, why: p.why }));
    await this.db.query(`UPDATE ai_limit_alerts SET recipients=$2::jsonb WHERE id=$1`, [alert.id, JSON.stringify(recipients)]).catch(() => undefined);

    // владельцам платформы: письмо со ссылкой на консоль
    // тестовые компании консоль скрывает — и письма о них владельцам платформы не нужны; о 90 % — только строка в консоли
    const staff = t?.is_test || level === 90 ? [] : await this.db.many<{ id: string; email: string }>(
      `SELECT id::text, email FROM pc_accounts WHERE status='active' AND 'owner' = ANY(roles)`).catch(() => []);
    const who = recipients.map((r) => `${r.name ?? 'без имени'} (${r.why})`).join(', ') || 'некому: нет активных владельцев';
    const pcText = `${t?.name ?? 'Компания'} (#${tenantId}): ${level === 100 ? 'лимит ИИ закончился' : 'израсходовано 80% лимита ИИ'} — ${fmt(v.tokensUsed)} из ${fmt(v.tokensLimit)} токенов. Уведомлены: ${who}. Лимит обновится ${reset}. Поднять лимит: owner.qevo.one → «Компании» → «ИИ за месяц».`;
    for (const a of staff) {
      await this.db.query(
        `INSERT INTO mail_outbox (tenant_id, user_id, to_email, subject, body_text, body_html, event_key, dedup_key)
         VALUES ($1, NULL, $2, $3, $4, $5, 'ai.limit.platform', $6) ON CONFLICT (dedup_key) DO NOTHING`,
        [tenantId, a.email, `QEVO: ${subject.toLowerCase()} — ${t?.name ?? tenantId}`, pcText, `<p>${pcText}</p>`,
          `ai_limit_pc:${tenantId}:${a.id}:${month}:${level}`],
      ).catch(() => undefined);
    }
  }

  /** #5483: уведомления о лимите за последние 60 дней — для консоли владельца. */
  limitAlerts() {
    return this.db.many<{ id: string; tenant_id: string; name: string; month: string; level: number; tokens_used: number; tokens_limit: number; is_test: boolean; recipients: unknown; created_at: Date }>(
      `SELECT a.id::text, a.tenant_id::text, t.name, a.month, a.level, a.tokens_used::float8 AS tokens_used,
              a.tokens_limit::float8 AS tokens_limit, t.is_test, a.recipients, a.created_at
         FROM ai_limit_alerts a JOIN tenants t ON t.id=a.tenant_id
        WHERE a.created_at > now() - interval '60 days'
        ORDER BY a.created_at DESC LIMIT 100`);
  }

  /** Общие ключи сервера без организации (#4619: демо в Telegram-боте до регистрации). */
  globalKeys(): ResolvedAi {
    const s = {
      openaiKey: this.globalOpenai || undefined, anthropicKey: this.globalAnthropic || undefined,
      openrouterKey: this.globalOpenrouter || undefined, kimiKey: this.globalKimi || undefined,
      brainModel: liveModel(this.globalBrainModel) || undefined,
    };
    return { ...s, source: s.openaiKey || s.anthropicKey || s.openrouterKey || s.kimiKey ? 'global' : 'none' };
  }

  /** Есть ли общий ключ сервера и свой у компании — для карточки клиента в консоли поддержки. */
  async keysOf(tenantId: string): Promise<{ own: boolean; global: boolean }> {
    const r = await this.row(tenantId).catch(() => null);
    return {
      own: ownKey(r),
      global: !!(this.globalOpenai || this.globalAnthropic || this.globalOpenrouter || this.globalKimi),
    };
  }

  private row(tenantId: string) {
    return this.db.one<any>(`SELECT * FROM ai_settings WHERE tenant_id=$1`, [tenantId]);
  }

  /**
   * Лимит ИИ пространства (#4779, п. 6.6 и 12): шкала «использовано N из 1 000 000», дата
   * обновления, прогноз до конца месяца. `own` — свой ключ: лимита нет. Видят все сотрудники:
   * по нему чат задачи и итоги созвона решают, показывать ли «Лимит ИИ закончился».
   */
  async limit(tenantId: string) {
    const r = await this.row(tenantId).catch(() => null);
    const own = ownKey(r);
    const v = await this.trial(tenantId, true);
    return {
      own, platform: v.reason === 'platform',
      allowed: own || v.allowed,
      tokensUsed: v.tokensUsed, tokensLimit: v.tokensLimit,
      resetsAt: v.endsAt, forecast: v.forecast,
      serverKey: !!(this.globalOpenai || this.globalAnthropic || this.globalOpenrouter || this.globalKimi),
    };
  }

  /** Публичный статус (без раскрытия ключей). */
  async get(tenantId: string) {
    const r = await this.row(tenantId);
    return {
      openaiKeySet: !!r?.openai_key_enc,
      anthropicKeySet: !!r?.anthropic_key_enc,
      openrouterKeySet: !!r?.openrouter_key_enc,
      kimiKeySet: !!r?.kimi_key_enc,
      yandexKeySet: !!r?.yandex_key_enc,
      yandexFolder: r?.yandex_folder ?? null,
      brainModel: liveModel(r?.brain_model ?? this.globalBrainModel ?? null),
      /** #5696: компания выбирала модель, которую Kimi отключает, — экран объясняет замену. */
      retiredModel: isRetiredModel(r?.brain_model) ? String(r.brain_model) : null,
      globalOpenai: !!this.globalOpenai,
      globalAnthropic: !!this.globalAnthropic,
      globalOpenrouter: !!this.globalOpenrouter,
      globalKimi: !!this.globalKimi,
      /**
       * Пробный ИИ общим ключом (#4624): показываем, пока своего ключа нет. `serverKey` —
       * есть ли общий ключ на сервере вообще: без него пробовать нечем.
       */
      trial: ownKey(r) ? null : {
        ...(await this.trial(tenantId, true)),
        serverKey: !!(this.globalOpenai || this.globalAnthropic || this.globalOpenrouter || this.globalKimi),
      },
    };
  }

  /** Сохранить ключи/модель. undefined — не трогать; '' — очистить. */
  async update(tenantId: string, userId: string, patch: { openaiKey?: string; anthropicKey?: string; openrouterKey?: string; kimiKey?: string; yandexKey?: string; brainModel?: string }) {
    const cur = await this.row(tenantId);
    const openaiEnc = patch.openaiKey === undefined ? (cur?.openai_key_enc ?? null)
      : patch.openaiKey ? this.crypto.encrypt(patch.openaiKey.trim()) : null;
    const anthropicEnc = patch.anthropicKey === undefined ? (cur?.anthropic_key_enc ?? null)
      : patch.anthropicKey ? this.crypto.encrypt(patch.anthropicKey.trim()) : null;
    const openrouterEnc = patch.openrouterKey === undefined ? (cur?.openrouter_key_enc ?? null)
      : patch.openrouterKey ? this.crypto.encrypt(patch.openrouterKey.trim()) : null;
    const kimiEnc = patch.kimiKey === undefined ? (cur?.kimi_key_enc ?? null)
      : patch.kimiKey ? this.crypto.encrypt(patch.kimiKey.trim()) : null;
    // Яндекс: каталог узнаём по ключу сразу — без него запрос к модели не собрать
    let yandexEnc = cur?.yandex_key_enc ?? null;
    let yandexFolder: string | null = cur?.yandex_folder ?? null;
    if (patch.yandexKey !== undefined) {
      if (patch.yandexKey) {
        const folder = await this.yandexFolderOf(patch.yandexKey.trim());
        if (!folder) throw AppException.validation('Ключ Yandex AI Studio не подошёл: Яндекс не отдал список моделей. Проверьте ключ и права сервисного аккаунта (ai.languageModels.user).');
        yandexEnc = this.crypto.encrypt(patch.yandexKey.trim());
        yandexFolder = folder;
      } else { yandexEnc = null; yandexFolder = null; }
    }
    let brainModel: string | null = patch.brainModel === undefined ? (cur?.brain_model ?? null) : liveModel(patch.brainModel || null);
    // ключ Яндекса сняли — его модель никуда не ведёт
    if (patch.yandexKey === '' && (brainModel ?? '').startsWith(YANDEX_PREFIX)) brainModel = null;
    // Новый ключ Kimi без выбранной модели Kimi — переводим работу ИИ на Kimi сразу:
    // ради этого ключ и вводят (19.10, «перевести всю работу ИИ на эту модель»).
    if (patch.kimiKey && patch.brainModel === undefined && !/^kimi/i.test(brainModel ?? '')) brainModel = KIMI_DEFAULT_MODEL;
    // Ключ Kimi сняли — модель Kimi без ключа никуда не ведёт, возвращаем выбор по умолчанию.
    if (patch.kimiKey === '' && /^kimi/i.test(brainModel ?? '') && !this.globalKimi) brainModel = null;
    await this.db.query(
      `INSERT INTO ai_settings (tenant_id, openai_key_enc, anthropic_key_enc, openrouter_key_enc, kimi_key_enc, brain_model, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         openai_key_enc=EXCLUDED.openai_key_enc, anthropic_key_enc=EXCLUDED.anthropic_key_enc,
         openrouter_key_enc=EXCLUDED.openrouter_key_enc, kimi_key_enc=EXCLUDED.kimi_key_enc,
         brain_model=EXCLUDED.brain_model, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [tenantId, openaiEnc, anthropicEnc, openrouterEnc, kimiEnc, brainModel, userId],
    );
    await this.db.query(`UPDATE ai_settings SET yandex_key_enc = $2, yandex_folder = $3 WHERE tenant_id = $1`, [tenantId, yandexEnc, yandexFolder]);
    return this.get(tenantId);
  }

  /** Разрешить действующие ключи/модель для арендатора (ключ арендатора > глобальный). */
  async resolve(tenantId: string): Promise<ResolvedAi> {
    await this.loadPlatformKeys().catch(() => undefined);
    const r = await this.row(tenantId).catch(() => null);
    const dec = (enc?: string | null) => { try { return enc ? this.crypto.decrypt(enc) : undefined; } catch { return undefined; } };
    const tOpenai = dec(r?.openai_key_enc);
    const tAnthropic = dec(r?.anthropic_key_enc);
    const tOpenrouter = dec(r?.openrouter_key_enc);
    const tKimi = dec(r?.kimi_key_enc);
    const tYandex = dec(r?.yandex_key_enc);
    const yandex = tYandex && r?.yandex_folder ? { key: tYandex, folder: String(r.yandex_folder) } : null;
    // Выключатели и бюджет владельца платформы (консоль владельца): решение — до выбора
    // ключа, поэтому резервный провайдер его не обходит. Весь ИИ выключен — как без ключа:
    // возможности уходят на правила, как у компании без ИИ.
    const verdict = await this.guard.decision().catch(() => ({ any: true, shared: true, reason: null }));
    if (!verdict.any) return { brainModel: liveModel(r?.brain_model || this.globalBrainModel), source: 'none' };
    const own = !!(tOpenai || tAnthropic || tOpenrouter || tKimi || tYandex);
    // общий ключ сервера — только площадке вендора и новой компании в пробный период (#4624)
    const useGlobal = !own && verdict.shared && (this.globalOpenai || this.globalAnthropic || this.globalOpenrouter || this.globalKimi)
      ? (await this.trial(tenantId).catch(() => null))?.allowed === true
      : own;
    const g = (v?: string) => (useGlobal ? v : undefined);
    const openaiKey = tOpenai || g(this.globalOpenai);
    const anthropicKey = tAnthropic || g(this.globalAnthropic);
    const openrouterKey = tOpenrouter || g(this.globalOpenrouter);
    const kimiKey = tKimi || g(this.globalKimi);
    const brainModel = liveModel(r?.brain_model || this.globalBrainModel);
    const source: ResolvedAi['source'] = own ? 'tenant'
      : (openaiKey || anthropicKey || openrouterKey || kimiKey) ? 'global' : 'none';
    return { openaiKey, anthropicKey, openrouterKey, kimiKey, yandex, brainModel, source };
  }

  /** Список доступных чат-моделей: по ключу OpenAI + бесплатные модели OpenRouter (если задан его ключ). */
  async listModels(tenantId: string): Promise<string[]> {
    const { openaiKey, openrouterKey, kimiKey, yandex } = await this.resolve(tenantId);
    const kimi = kimiKey ? await this.kimiModels(kimiKey) : [];
    const ya = yandex ? (await this.yandexModels(yandex.key)).map((m) => `${YANDEX_PREFIX}${m}`) : [];
    const openai = openaiKey ? await this.openaiModels(openaiKey) : [];
    const openrouter = openrouterKey ? await this.openrouterFreeModels() : [];
    const all = [...kimi, ...ya, ...openai, ...openrouter];
    return all.length ? all : [OPENAI_DEFAULT_MODEL, OPENAI_BACKUP_MODEL];
  }

  /** Каталог Yandex Cloud по ключу: он стоит в адресах моделей gpt://<каталог>/… */
  private async yandexFolderOf(key: string): Promise<string | null> {
    try {
      const res = await fetch(`${YANDEX_BASE_URL}/models`, { headers: { Authorization: `Api-Key ${key}` }, signal: AbortSignal.timeout(15000) });
      const json: any = await res.json();
      const id = (json?.data ?? []).map((m: any) => String(m?.id ?? '')).find((x: string) => x.startsWith('gpt://'));
      return id ? id.split('/')[2] || null : null;
    } catch (e) {
      this.log.warn(`yandexFolderOf: ${(e as Error).message}`);
      return null;
    }
  }

  /** Чат-модели Яндекса (без эмбеддингов и речи): id после каталога — «yandexgpt/latest». */
  private async yandexModels(key: string): Promise<string[]> {
    try {
      const res = await fetch(`${YANDEX_BASE_URL}/models`, { headers: { Authorization: `Api-Key ${key}` }, signal: AbortSignal.timeout(15000) });
      const json: any = await res.json();
      const ids: string[] = (json?.data ?? []).map((m: any) => String(m?.id ?? '').split('/').slice(3).join('/'))
        .filter((x: string) => x && !/embedding|text-search|speech|deprecated/i.test(x));
      return ids.length ? ids : YANDEX_KNOWN_MODELS;
    } catch (e) {
      this.log.warn(`yandexModels failed: ${(e as Error).message}`);
      return YANDEX_KNOWN_MODELS;
    }
  }

  /** Чат-модели Kimi по ключу; не отдались — известный список (октябрь 2026). */
  private async kimiModels(kimiKey: string): Promise<string[]> {
    try {
      const res = await fetch(`${KIMI_BASE_URL}/models`, {
        headers: { Authorization: `Bearer ${kimiKey}` }, signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json();
      const ids: string[] = (json?.data ?? []).map((m: any) => m.id).filter((id: any) => typeof id === 'string' && /^kimi/i.test(id) && !isRetiredModel(id));
      // #4921: K3.1 Pro показываем, даже если список аккаунта её ещё не отдаёт (открывается после
      // пополнения) — недоступная модель откатится на K3, а не сломает работу ИИ
      const all = [...new Set([...ids, 'kimi-k3.1-pro'])];
      return ids.length ? [KIMI_DEFAULT_MODEL, ...all.filter((x) => x !== KIMI_DEFAULT_MODEL).sort()] : KIMI_FALLBACK_MODELS;
    } catch (e) {
      this.log.warn(`kimiModels failed: ${(e as Error).message}`);
      return KIMI_FALLBACK_MODELS;
    }
  }

  private async openaiModels(openaiKey: string): Promise<string[]> {
    const fallback = [OPENAI_DEFAULT_MODEL, OPENAI_BACKUP_MODEL, 'gpt-5.4-mini'];
    try {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${openaiKey}` }, signal: AbortSignal.timeout(15000),
      });
      const json: any = await res.json();
      const ids: string[] = (json?.data ?? []).map((m: any) => m.id).filter(Boolean);
      const chat = ids.filter((id) => /^(gpt-|o\d|chatgpt)/i.test(id) && !/(embedding|whisper|tts|audio|image|dall-e|realtime|moderation|transcribe)/i.test(id));
      return chat.length ? chat.sort() : fallback;
    } catch (e) {
      this.log.warn(`openaiModels failed: ${(e as Error).message}`);
      return fallback;
    }
  }

  /** Бесплатные модели OpenRouter (id оканчиваются на ':free'). Список публичный, без ключа. */
  private async openrouterFreeModels(): Promise<string[]> {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15000) });
      const json: any = await res.json();
      const ids: string[] = (json?.data ?? []).map((m: any) => m.id).filter((id: any) => typeof id === 'string' && id.endsWith(':free'));
      return ids.length ? ids.sort() : OPENROUTER_FREE_FALLBACK;
    } catch (e) {
      this.log.warn(`openrouterFreeModels failed: ${(e as Error).message}`);
      return OPENROUTER_FREE_FALLBACK;
    }
  }
}
