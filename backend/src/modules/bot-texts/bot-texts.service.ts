import { Global, Injectable, Module } from '@nestjs/common';
import { createHash } from 'crypto';
import { NOTE_DRAFT } from '../prompts/code-default';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { SETTINGS, settingValue } from './settings';

export type BotTextKind = 'handbook' | 'qa' | 'tool' | 'setting';
export interface BotTextRow { id: string; kind: BotTextKind; name: string; version: number; body: Record<string, unknown>; status: string; note: string | null; created_by: string | null; created_at: Date }

/**
 * #5309, п. 3: версии справки бота и ответов базы вопросов-ответов. Код читает активную
 * версию поверх текста из файлов; пространство платформы (песочница) — ещё и версию «sandbox».
 * Кэш 30 с: справку и ответы читают часто, меняют редко.
 */
@Injectable()
export class BotTextsService {
  private cache: { at: number; rows: BotTextRow[]; platform: string | null } | null = null;
  constructor(private readonly db: DbService) {}

  private async live() {
    if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache;
    const [rows, p] = await Promise.all([
      this.db.many<BotTextRow>(`SELECT id::text, kind, name, version, body, status, note, created_by, created_at FROM bot_texts WHERE status IN ('sandbox', 'active')`).catch(() => [] as BotTextRow[]),
      this.db.one<{ id: string }>(`SELECT id::text FROM tenants WHERE is_platform LIMIT 1`).catch(() => null),
    ]);
    this.cache = { at: Date.now(), rows, platform: p?.id ?? null };
    return this.cache;
  }

  /** Действующие замены: активные; для пространства платформы поверх — песочница. */
  async effective(kind: BotTextKind, tenantId?: string | null): Promise<Map<string, Record<string, unknown>>> {
    const c = await this.live();
    const out = new Map<string, Record<string, unknown>>();
    for (const r of c.rows) if (r.kind === kind && r.status === 'active') out.set(r.name, r.body);
    if (tenantId && c.platform && String(tenantId) === c.platform) {
      for (const r of c.rows) if (r.kind === kind && r.status === 'sandbox') out.set(r.name, r.body);
    }
    return out;
  }

  /** #5309, п. 5: значение настройки — активное (песочница — у пространства платформы), иначе из кода. */
  async setting<T extends number | string | boolean>(key: string, tenantId: string | null | undefined, fallback: T): Promise<T> {
    const def = SETTINGS.find((s) => s.key === key);
    const o = (await this.effective('setting', tenantId ?? null).catch(() => new Map())).get(key);
    if (!def || !o || o.value === undefined) return fallback;
    try { return settingValue(def, o.value) as T; } catch { return fallback; }
  }

  versions(kind: BotTextKind, name: string) {
    return this.db.many<BotTextRow>(
      `SELECT id::text, kind, name, version, body, status, note, created_by, created_at FROM bot_texts WHERE kind=$1 AND name=$2 ORDER BY version DESC`, [kind, name]);
  }

  async names(kind: BotTextKind) {
    return this.db.many<{ name: string; versions: number; active: number | null; sandbox: number | null }>(
      `SELECT name, count(*)::int AS versions, max(version) FILTER (WHERE status='active') AS active, max(version) FILTER (WHERE status='sandbox') AS sandbox
         FROM bot_texts WHERE kind=$1 GROUP BY name ORDER BY name`, [kind]);
  }

  async draft(kind: BotTextKind, name: string, body: Record<string, unknown>, note: string | null, by: string | null) {
    const row = await this.db.withTransaction(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('bot_texts:' || $1::text || ':' || $2::text))`, [kind, name]);
      return (await c.query<{ version: number }>(
        `INSERT INTO bot_texts (kind, name, version, body, status, note, created_by)
         VALUES ($1::varchar, $2::varchar, COALESCE((SELECT max(version) FROM bot_texts WHERE kind=$1::varchar AND name=$2::varchar), 0) + 1, $3::jsonb, 'draft', $4, $5) RETURNING version`,
        [kind, name, JSON.stringify(body), note, by])).rows[0];
    });
    return { kind, name, version: row.version, status: 'draft' };
  }

  /** Версию — в песочницу (пространство платформы). Прежняя версия песочницы — снова черновик. */
  async sandbox(kind: BotTextKind, name: string, version: number) {
    await this.need(kind, name, version);
    await this.db.withTransaction(async (c) => {
      await c.query(`UPDATE bot_texts SET status='draft' WHERE kind=$1 AND name=$2 AND status='sandbox'`, [kind, name]);
      await c.query(`UPDATE bot_texts SET status='sandbox' WHERE kind=$1 AND name=$2 AND version=$3 AND status IN ('draft', 'old')`, [kind, name, version]);
    });
    this.cache = null;
    return { kind, name, sandbox: version };
  }

  /** «Включить для всех» — только человек с кодом (контроллер). */
  async activate(kind: BotTextKind, name: string, version: number) {
    await this.need(kind, name, version);
    const was = (await this.db.one<{ version: number }>(`SELECT version FROM bot_texts WHERE kind=$1 AND name=$2 AND status='active'`, [kind, name]))?.version ?? null;
    await this.db.withTransaction(async (c) => {
      await c.query(`UPDATE bot_texts SET status='old' WHERE kind=$1 AND name=$2 AND status='active'`, [kind, name]);
      await c.query(`UPDATE bot_texts SET status='active' WHERE kind=$1 AND name=$2 AND version=$3`, [kind, name, version]);
    });
    this.cache = null;
    return { kind, name, from: was, to: version };
  }

  /** #5619: несколько текстов одним разом — либо включились все, либо ни один. */
  async activateMany(items: { kind: BotTextKind; name: string; version: number }[]) {
    const out: { kind: BotTextKind; name: string; from: number | null; to: number }[] = [];
    await this.db.withTransaction(async (c) => {
      for (const { kind, name, version } of items) {
        const was = (await c.query<{ version: number }>(`UPDATE bot_texts SET status='old' WHERE kind=$1 AND name=$2 AND status='active' RETURNING version`, [kind, name])).rows[0]?.version ?? null;
        const on = await c.query(`UPDATE bot_texts SET status='active' WHERE kind=$1 AND name=$2 AND version=$3`, [kind, name, version]);
        if (!on.rowCount) throw AppException.notFound(`Версии ${version} у «${name}» нет — ничего не включено`);
        out.push({ kind, name, from: was, to: version });
      }
    });
    this.cache = null;
    return out;
  }

  /** #5619: последняя версия каждого текста — для списка в консоли. */
  latest() {
    return this.db.many<BotTextRow>(
      `SELECT DISTINCT ON (kind, name) id::text, kind, name, version, body, status, note, created_by, created_at FROM bot_texts ORDER BY kind, name, version DESC`);
  }

  /** Откат: на предыдущую рабочую версию; её нет — снова текст из кода. */
  async rollback(kind: BotTextKind, name: string) {
    const cur = await this.db.one<{ version: number }>(`SELECT version FROM bot_texts WHERE kind=$1 AND name=$2 AND status='active'`, [kind, name]);
    if (!cur) throw AppException.conflict('Активной версии нет — работает текст из кода');
    const prev = await this.db.one<{ version: number }>(
      `SELECT version FROM bot_texts WHERE kind=$1 AND name=$2 AND status='old' AND version < $3 ORDER BY version DESC LIMIT 1`, [kind, name, cur.version]);
    await this.db.withTransaction(async (c) => {
      await c.query(`UPDATE bot_texts SET status='old' WHERE kind=$1 AND name=$2 AND version=$3`, [kind, name, cur.version]);
      if (prev) await c.query(`UPDATE bot_texts SET status='active' WHERE kind=$1 AND name=$2 AND version=$3`, [kind, name, prev.version]);
    });
    this.cache = null;
    return { kind, name, from: cur.version, to: prev?.version ?? 'текст из кода' };
  }

  /**
   * #5602: тексты из кода при старте. Своя версия в консоли действует дальше — код её не заменяет;
   * но если текст в самом коде изменился, он ложится рядом черновиком. Возвращает, что добавлено.
   */
  async noteCodeTexts(kind: BotTextKind, texts: Map<string, Record<string, unknown>>): Promise<string[]> {
    const names = [...texts.keys()];
    if (!names.length) return [];
    const hashes = names.map((n) => createHash('sha256').update(JSON.stringify(texts.get(n))).digest('hex'));
    // прежний отпечаток и запись нового — одним запросом: второй процесс изменений уже не увидит
    const changed = await this.db.many<{ name: string }>(
      `WITH src AS (SELECT * FROM unnest($2::text[], $3::text[]) AS s(name, hash)),
            old AS (SELECT c.name, c.hash FROM bot_code_texts c WHERE c.kind = $1::varchar),
            up AS (INSERT INTO bot_code_texts (kind, name, hash) SELECT $1::varchar, s.name, s.hash FROM src s
                   ON CONFLICT (kind, name) DO UPDATE SET hash = EXCLUDED.hash, seen_at = now() WHERE bot_code_texts.hash <> EXCLUDED.hash RETURNING name)
       SELECT up.name FROM up JOIN old ON old.name = up.name
        WHERE EXISTS (SELECT 1 FROM bot_texts b WHERE b.kind = $1::varchar AND b.name = up.name AND b.status IN ('active', 'sandbox'))`,
      [kind, names, hashes]);
    for (const { name } of changed) await this.draft(kind, name, texts.get(name)!, NOTE_DRAFT, 'Обновление QEVO');
    return changed.map((x) => x.name);
  }

  private async need(kind: BotTextKind, name: string, version: number) {
    const r = await this.db.one(`SELECT 1 FROM bot_texts WHERE kind=$1 AND name=$2 AND version=$3`, [kind, name, version]);
    if (!r) throw AppException.notFound('Версия не найдена');
  }
}

@Global()
@Module({ providers: [BotTextsService], exports: [BotTextsService] })
export class BotTextsModule {}
