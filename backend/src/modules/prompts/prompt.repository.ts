import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../../database/db.service';
import { CodeAction, codeTextAction, NOTE_DRAFT, noteUrgent, VersionLite } from './code-default';

export interface PromptTemplateRow {
  id: string;
  tenant_id: string | null;
  key: string;
  title: string;
  description: string | null;
  created_at: string;
}

export interface PromptVersionRow {
  id: string;
  template_id: string;
  version: number;
  body: string;
  model: string | null;
  params: Record<string, unknown>;
  variables: unknown[];
  status: 'draft' | 'testing' | 'active' | 'deprecated';
  ab_split: number | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
  chosen_at?: string | null;
  chosen_by?: string | null;
}

/** Хранилище шаблонов/версий промптов. Приоритет: tenant-override > глобальный дефолт (tenant_id IS NULL). */
@Injectable()
export class PromptRepository {
  constructor(private readonly db: DbService) {}

  /** Шаблон арендатора по ключу (переопределение). */
  findTenantTemplate(tenantId: string, key: string) {
    return this.db.one<PromptTemplateRow>(
      `SELECT * FROM prompt_templates WHERE tenant_id=$1 AND key=$2`,
      [tenantId, key],
    );
  }

  async isPlatform(tenantId: string): Promise<boolean> {
    return !!(await this.db.one(`SELECT 1 FROM tenants WHERE id=$1 AND is_platform`, [tenantId]));
  }

  /** Глобальный системный дефолт по ключу. */
  findGlobalTemplate(key: string) {
    return this.db.one<PromptTemplateRow>(
      `SELECT * FROM prompt_templates WHERE tenant_id IS NULL AND key=$1`,
      [key],
    );
  }

  /** Действующий шаблон для арендатора: его override, иначе глобальный дефолт. */
  async effectiveTemplate(tenantId: string, key: string) {
    return (await this.findTenantTemplate(tenantId, key)) ?? (await this.findGlobalTemplate(key));
  }

  activeVersion(templateId: string) {
    return this.db.one<PromptVersionRow>(
      `SELECT * FROM prompt_versions WHERE template_id=$1 AND status='active'
        ORDER BY version DESC LIMIT 1`,
      [templateId],
    );
  }

  /** Версия под A/B (B-вариант): status='testing' со сплитом. */
  testingVersion(templateId: string) {
    return this.db.one<PromptVersionRow>(
      `SELECT * FROM prompt_versions WHERE template_id=$1 AND status='testing' AND ab_split IS NOT NULL
        ORDER BY version DESC LIMIT 1`,
      [templateId],
    );
  }

  /** Пометить версию как B-вариант A/B (демоутит прочие testing→draft; инвариант «один testing»). */
  async setTesting(templateId: string, version: number, split: number): Promise<void> {
    await this.db.withTransaction(async (c) => {
      await c.query(
        `UPDATE prompt_versions SET status='draft', ab_split=NULL
          WHERE template_id=$1 AND status='testing' AND version<>$2`,
        [templateId, version],
      );
      await c.query(
        `UPDATE prompt_versions SET status='testing', ab_split=$3 WHERE template_id=$1 AND version=$2`,
        [templateId, version, split],
      );
    });
  }

  listVersions(templateId: string) {
    return this.db.many<PromptVersionRow>(
      `SELECT * FROM prompt_versions WHERE template_id=$1 ORDER BY version DESC`,
      [templateId],
    );
  }

  getVersion(templateId: string, version: number) {
    return this.db.one<PromptVersionRow>(
      `SELECT * FROM prompt_versions WHERE template_id=$1 AND version=$2`,
      [templateId, version],
    );
  }

  /** #5127: глобальный дефолт из кода (промпты бота заводятся при старте, а не миграцией). */
  insertGlobalTemplate(key: string, title: string, description: string) {
    return this.db.one<PromptTemplateRow>(
      `INSERT INTO prompt_templates (tenant_id, key, title, description) VALUES (NULL, $1, $2, $3) RETURNING *`,
      [key, title, description],
    );
  }

  updateTemplateMeta(id: string, title: string, description: string) {
    return this.db.query(`UPDATE prompt_templates SET title=$2, description=$3 WHERE id=$1`, [id, title, description]);
  }

  /** Все ключи (глобальные дефолты определяют полный набор фич). */
  listGlobalKeys() {
    return this.db.many<PromptTemplateRow>(
      `SELECT * FROM prompt_templates WHERE tenant_id IS NULL ORDER BY key`,
    );
  }

  /** Клонирует глобальный дефолт в override арендатора (клон-он-райт) + сид базовой версии. */
  async cloneToTenant(tenantId: string, global: PromptTemplateRow): Promise<PromptTemplateRow> {
    return this.db.withTransaction(async (c: PoolClient) => {
      const t = (await c.query<PromptTemplateRow>(
        `INSERT INTO prompt_templates (tenant_id, key, title, description)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [tenantId, global.key, global.title, global.description],
      )).rows[0];
      // базовая версия = текущий глобальный active (даёт цель для отката к исходнику)
      const g = (await c.query<PromptVersionRow>(
        `SELECT * FROM prompt_versions WHERE template_id=$1 AND status='active' ORDER BY version DESC LIMIT 1`,
        [global.id],
      )).rows[0];
      if (g) {
        await c.query(
          `INSERT INTO prompt_versions (template_id, version, body, model, params, variables, status, note)
           VALUES ($1,1,$2,$3,$4,$5,'active',$6)`,
          [t.id, g.body, g.model, g.params, JSON.stringify(g.variables), 'Импортировано из системного дефолта'],
        );
      }
      return t;
    });
  }

  /**
   * #5309: промпт из кода впервые попал в PromptOps — глобальный шаблон и версия 1 (активна) с текстом
   * из кода. Есть уже — ничего не трогаем: версии ведут люди в «Обучении агента».
   */
  async ensureGlobalDefault(key: string, title: string, body: string): Promise<boolean> {
    return this.db.withTransaction(async (c) => {
      const t = await c.query<{ id: string }>(
        `INSERT INTO prompt_templates (tenant_id, key, title, description)
         SELECT NULL, $1::varchar, $2::varchar, 'Промпт из кода — первая версия заведена автоматически (#5309)'
          WHERE NOT EXISTS (SELECT 1 FROM prompt_templates WHERE tenant_id IS NULL AND key = $1::varchar)
         RETURNING id::text`, [key, title.slice(0, 200)]);
      if (!t.rows[0]) return false;
      await c.query(
        `INSERT INTO prompt_versions (template_id, version, body, params, status, note) VALUES ($1, 1, $2, '{}'::jsonb, 'active', 'Текст из кода (#5309)')`,
        [t.rows[0].id, body]);
      return true;
    });
  }

  /**
   * #5602: текст инструкции из кода при старте. Выбор человека не вытесняем — новый текст ложится
   * черновиком. Замок на ключ: процессов при выкладке несколько, а черновик нужен один.
   */
  async applyCodeText(key: string, body: string, notes: { first: string; update: string }, urgent?: string | null): Promise<{ action: CodeAction; from: number | null; version: number | null }> {
    return this.db.withTransaction(async (c) => {
      const t = await c.query<{ id: string }>(`SELECT id::text FROM prompt_templates WHERE tenant_id IS NULL AND key = $1 FOR UPDATE`, [key]);
      if (!t.rows[0]) return { action: 'keep' as CodeAction, from: null, version: null };
      const id = t.rows[0].id;
      const list = (await c.query<VersionLite>(
        `SELECT version, body, status, note, created_by::text, chosen_at FROM prompt_versions WHERE template_id = $1 ORDER BY version`, [id])).rows;
      const from = list.filter((v) => v.status === 'active').at(-1)?.version ?? null;
      const action = codeTextAction(list, body, urgent);
      if (action === 'keep') return { action, from, version: null };
      const on = action !== 'draft';
      if (on) await c.query(`UPDATE prompt_versions SET status = 'deprecated' WHERE template_id = $1 AND status = 'active'`, [id]);
      const note = action === 'first' ? notes.first : action === 'activate' ? notes.update : action === 'urgent' ? noteUrgent(urgent!) : NOTE_DRAFT;
      const r = await c.query<{ version: number }>(
        `INSERT INTO prompt_versions (template_id, version, body, params, status, note)
         SELECT $1::bigint, COALESCE(max(version), 0) + 1, $2::text, '{}'::jsonb, $3::varchar, $4::text FROM prompt_versions WHERE template_id = $1::bigint RETURNING version`,
        [id, body, on ? 'active' : 'draft', note]);
      if (action === 'draft' || action === 'urgent') {
        await c.query(`INSERT INTO pc_audit (action, target, meta) VALUES ($1, $2, $3::jsonb)`,
          [action === 'urgent' ? 'agent.prompt.code_replace' : 'agent.prompt.code_draft', key, JSON.stringify({ from, version: r.rows[0].version, why: urgent ?? undefined })]);
      }
      return { action, from, version: r.rows[0].version };
    });
  }

  /** Срочная замена: письмо тем, кто ведёт обучение и владеет платформой. */
  async mailReplaced(key: string, title: string, from: number | null, to: number, why: string): Promise<void> {
    const text = `Обновление приложения срочно заменило инструкцию «${title}» (${key}): была версия ${from ?? '—'}, действует ${to}. Причина: ${why}. Вернуть прежнюю: owner.qevo.one → «Обучение агента» → «Промпты».`;
    await this.db.query(
      `INSERT INTO mail_outbox (tenant_id, user_id, to_email, subject, body_text, body_html, event_key, dedup_key)
       SELECT t.id, NULL, a.email, $1::text, $2::text, '<p>' || $2::text || '</p>', 'ai.prompt.replaced', 'prompt_replaced:' || $3::text || ':' || $4::text || ':' || a.id
         FROM pc_accounts a CROSS JOIN (SELECT id FROM tenants WHERE is_platform ORDER BY id LIMIT 1) t
        WHERE a.status = 'active' AND a.roles && ARRAY['owner', 'trainer']::text[]
       ON CONFLICT (dedup_key) DO NOTHING`,
      [`QEVO: инструкция «${title}» заменена обновлением`, text, key, String(to)]);
  }

  async nextVersion(templateId: string): Promise<number> {
    const r = await this.db.one<{ max: number | null }>(
      `SELECT max(version) AS max FROM prompt_versions WHERE template_id=$1`,
      [templateId],
    );
    return (r?.max ?? 0) + 1;
  }

  insertVersion(v: {
    templateId: string; version: number; body: string; model: string | null;
    params: Record<string, unknown>; variables: unknown[]; status: string; note: string | null; createdBy: string | null;
  }) {
    return this.db.one<PromptVersionRow>(
      `INSERT INTO prompt_versions (template_id, version, body, model, params, variables, status, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [v.templateId, v.version, v.body, v.model, JSON.stringify(v.params), JSON.stringify(v.variables), v.status, v.note, v.createdBy],
    );
  }

  /**
   * Активация версии с инвариантом «одна active»: прочие active→deprecated.
   * Активируемая версия становится контролем — сбрасываем её ab_split (промоут B-варианта завершает A/B).
   */
  /** by — кто включил для всех: такую версию обновление приложения не заменит (#5602). */
  async activateVersion(templateId: string, version: number, by?: string | null): Promise<void> {
    await this.db.withTransaction(async (c) => {
      await c.query(
        `UPDATE prompt_versions SET status='deprecated'
          WHERE template_id=$1 AND status='active' AND version<>$2`,
        [templateId, version],
      );
      await c.query(
        `UPDATE prompt_versions SET status='active', ab_split=NULL,
                chosen_at = CASE WHEN $3::text IS NULL THEN chosen_at ELSE now() END, chosen_by = COALESCE($3::text, chosen_by)
          WHERE template_id=$1 AND version=$2`,
        [templateId, version, by ?? null],
      );
    });
  }

  setStatus(templateId: string, version: number, status: string) {
    return this.db.query(
      `UPDATE prompt_versions SET status=$3 WHERE template_id=$1 AND version=$2`,
      [templateId, version, status],
    );
  }

  /**
   * Метрики по версиям шаблона — СТРОГО в разрезе арендатора (важно для глобальных дефолтов,
   * которые делят versionId между tenant'ами: без tenant-фильтра счётчики потекли бы между ними).
   * Вызовы/токены из ai_usage + агрегаты обратной связи (👍/👎/переделки) из prompt_feedback.
   */
  /** #5127: метрики глобальной версии по ВСЕМ компаниям — для консоли обучения (без обратной связи по арендатору). */
  metricsByVersionAll(templateId: string, days: number) {
    return this.db.many<any>(
      `SELECT v.version, v.status,
              count(u.id)::int AS calls,
              coalesce(sum(u.input_tokens),0)::int AS input_tokens,
              coalesce(sum(u.output_tokens),0)::int AS output_tokens,
              count(DISTINCT u.tenant_id)::int AS tenants
         FROM prompt_versions v
         LEFT JOIN ai_usage u ON u.prompt_version_id = v.id AND u.created_at > now() - make_interval(days => $2)
        WHERE v.template_id = $1
        GROUP BY v.version, v.status ORDER BY v.version DESC`,
      [templateId, days],
    );
  }

  metricsByVersion(templateId: string, days: number, tenantId: string) {
    return this.db.many<any>(
      `SELECT v.version, v.status,
              count(u.id)::int AS calls,
              coalesce(sum(u.input_tokens),0)::int AS input_tokens,
              coalesce(sum(u.output_tokens),0)::int AS output_tokens,
              coalesce(sum((u.cache_hit)::int),0)::int AS cache_hits,
              (SELECT count(*) FROM prompt_feedback f
                WHERE f.prompt_version_id=v.id AND f.tenant_id=$3 AND f.rating>0)::int AS up,
              (SELECT count(*) FROM prompt_feedback f
                WHERE f.prompt_version_id=v.id AND f.tenant_id=$3 AND f.rating<0)::int AS down,
              (SELECT count(*) FROM prompt_feedback f
                WHERE f.prompt_version_id=v.id AND f.tenant_id=$3 AND f.reworked)::int AS reworked
         FROM prompt_versions v
         LEFT JOIN ai_usage u
           ON u.prompt_version_id = v.id
          AND u.tenant_id = $3
          AND u.created_at > now() - ($2 || ' days')::interval
        WHERE v.template_id=$1
        GROUP BY v.id, v.version, v.status
        ORDER BY v.version DESC`,
      [templateId, days, tenantId],
    );
  }

  /** Владелец версии: tenant_id шаблона (NULL = глобальный дефолт). null-строка → версии нет. */
  versionOwner(versionId: string) {
    return this.db.one<{ tenant_id: string | null }>(
      `SELECT t.tenant_id FROM prompt_versions v JOIN prompt_templates t ON t.id=v.template_id WHERE v.id=$1`,
      [versionId],
    );
  }

  insertFeedback(i: { tenantId: string; promptVersionId: string; rating: number; reworked: boolean; userId: string | null }) {
    return this.db.query(
      `INSERT INTO prompt_feedback (tenant_id, prompt_version_id, rating, reworked, user_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [i.tenantId, i.promptVersionId, i.rating, i.reworked, i.userId],
    );
  }
}
