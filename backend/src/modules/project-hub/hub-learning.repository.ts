import { Injectable } from '@nestjs/common';
import { hubItemVisibleSql } from '../../common/access/project-visibility';
import { hasTextSql } from '../knowledge/text-mark';
import { DbService } from '../../database/db.service';
import { LearnedRule, ruleKey, SkillDraft } from './hub-learning-rules';

export interface LearnItemRow {
  id: string; project_id: string; project: string; title: string; file_id: string | null; file_name: string | null;
  to_user: string | null; hash: string; trust: string | null;
}
export interface RuleRow {
  id: string; item_id: string; project_id: string; text: string; original: string | null; section: string | null;
  status: 'new' | 'ok' | 'fixed' | 'off'; title: string; trust: string | null;
}
export interface ConflictRow {
  id: string; project_id: string; topic: string; verdict: string;
  a_text: string; a_title: string; a_item: string; b_text: string; b_title: string; b_item: string;
}
export interface UnreadRow { item_id: string; project_id: string; file_id: string | null; title: string; reason: string; can?: boolean }

/** Файлы и документы, которые бот изучает: у обычных ссылок и заметок учить нечего. */
const LEARNABLE = `(i.kind = 'file' OR i.category = 'doc' OR i.url ~ '^https://docs\\.google\\.com/')`;

/** Кому сводка: получатель или ответственный проекта, если он работает; никого нет — владелец пространства. */
const RECIPIENT = `COALESCE(
  (SELECT u.id FROM users u WHERE u.id = COALESCE(p.hub_summary_to, p.owner_user_id) AND u.is_active),
  (SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.tenant_id = p.tenant_id AND r.code = 'owner' AND u.is_active AND NOT u.is_service ORDER BY u.id LIMIT 1))::text`;

/** Хранение «Что я выучил» (#5110): правила, противоречия, предложения навыков, вечерние сводки. */
@Injectable()
export class HubLearningRepository {
  constructor(private readonly db: DbService) {}

  /** Пространства, где наступил вечерний час и сегодня ещё не учились. */
  dueTenants(now: Date): Promise<{ id: string; day: string }[]> {
    const local = `(($1::timestamptz) AT TIME ZONE COALESCE(t.timezone, 'Europe/Moscow'))`;
    return this.db.many(
      `SELECT t.id::text, ${local}::date::text AS day FROM tenants t
        WHERE EXTRACT(HOUR FROM ${local}) >= t.hub_learn_hour
          AND NOT EXISTS (SELECT 1 FROM hub_learn_days d WHERE d.tenant_id = t.id AND d.day = ${local}::date)
          AND EXISTS (SELECT 1 FROM project_hub_items i JOIN projects p ON p.id = i.project_id
                       WHERE i.tenant_id = t.id AND i.removed_at IS NULL AND p.hub_librarian AND p.status <> 'archived' AND ${LEARNABLE})
        ORDER BY t.id LIMIT 200`, [now]);
  }

  async claimDay(tenantId: string, day: string): Promise<boolean> {
    return !!(await this.db.one(`INSERT INTO hub_learn_days (tenant_id, day) VALUES ($1, $2::date) ON CONFLICT DO NOTHING RETURNING tenant_id`, [tenantId, day]));
  }

  async finishDay(tenantId: string, day: string, learned: number): Promise<void> {
    await this.db.query(`UPDATE hub_learn_days SET finished_at = now(), learned = $3 WHERE tenant_id = $1 AND day = $2::date`, [tenantId, day, learned]);
  }

  /** Новое и изменённое: текст уже в памяти бота, а этой версии правил ещё нет. Свежее — первым. */
  toLearn(tenantId: string, limit: number): Promise<LearnItemRow[]> {
    return this.db.many(
      `SELECT i.id::text, i.project_id::text, p.name AS project, i.title, i.file_id::text, f.file_name, i.trust,
              ${RECIPIENT} AS to_user, k.hash
         FROM project_hub_items i
         JOIN projects p ON p.id = i.project_id AND p.hub_librarian AND p.status <> 'archived'
         JOIN LATERAL (SELECT max(content_hash) AS hash, bool_or(${hasTextSql('content')}) AS has_text FROM knowledge_chunks c
                        WHERE c.tenant_id = i.tenant_id AND c.source_type = 'hub' AND c.source_id = i.id) k ON k.has_text
         LEFT JOIN files f ON f.id = i.file_id
         LEFT JOIN hub_learned_items l ON l.item_id = i.id
        WHERE i.tenant_id = $1 AND i.removed_at IS NULL AND i.trust IS DISTINCT FROM 'off' AND ${LEARNABLE}
          AND l.hash IS DISTINCT FROM k.hash
        ORDER BY i.created_at DESC LIMIT $2`, [tenantId, limit]);
  }

  /** Файлы без текста, о которых ещё не говорили; час — очереди памяти на разбор. */
  unread(tenantId: string): Promise<(LearnItemRow & { file_type: string | null; file_size: string | null })[]> {
    return this.db.many(
      `SELECT i.id::text, i.project_id::text, p.name AS project, i.title, i.file_id::text, f.file_name, i.trust,
              ${RECIPIENT} AS to_user, '' AS hash, f.content_type AS file_type, f.size_bytes::text AS file_size
         FROM project_hub_items i
         JOIN projects p ON p.id = i.project_id AND p.hub_librarian AND p.status <> 'archived'
         JOIN files f ON f.id = i.file_id
        WHERE i.tenant_id = $1 AND i.kind = 'file' AND i.removed_at IS NULL AND i.trust IS DISTINCT FROM 'off'
          AND i.created_at < now() - interval '1 hour'
          AND NOT EXISTS (SELECT 1 FROM chats hc WHERE hc.id = (i.origin->>'chatId')::bigint AND hc.is_private AND hc.kind <> 'project')
          AND NOT EXISTS (SELECT 1 FROM hub_learned_items l WHERE l.item_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM knowledge_chunks c WHERE c.tenant_id = i.tenant_id AND c.source_type = 'hub' AND c.source_id = i.id
                             AND ${hasTextSql('c.content')})
        ORDER BY i.created_at DESC LIMIT 200`, [tenantId]);
  }

  async markUnread(ids: string[]): Promise<void> {
    if (ids.length) await this.db.query(`INSERT INTO hub_learned_items (item_id, hash) SELECT unnest($1::bigint[]), 'unread' ON CONFLICT (item_id) DO NOTHING`, [ids]);
  }

  /** Текст записи — из памяти бота: там он уже прочитан и без личных данных. */
  async text(tenantId: string, itemId: string): Promise<string> {
    const rows = await this.db.many<{ content: string }>(
      `SELECT content FROM knowledge_chunks WHERE tenant_id = $1 AND source_type = 'hub' AND source_id = $2 ORDER BY chunk_index`, [tenantId, itemId]);
    return rows.map((r) => r.content).join('\n');
  }

  /** Новая версия файла: непроверенные правила меняются, проверенные человеком остаются и не повторяются. */
  async saveLearned(tenantId: string, itemId: string, hash: string, summary: string | null, rules: LearnedRule[], skill: SkillDraft | null): Promise<void> {
    await this.db.withTransaction(async (c) => {
      await c.query(`DELETE FROM hub_rules WHERE item_id = $1 AND status = 'new'`, [itemId]);
      const kept = (await c.query(`SELECT text, original FROM hub_rules WHERE item_id = $1`, [itemId])).rows as { text: string; original: string | null }[];
      const known = new Set(kept.flatMap((k) => [k.text, k.original ?? '']).map(ruleKey));
      for (const r of rules) {
        if (known.has(ruleKey(r.text))) continue;
        await c.query(`INSERT INTO hub_rules (tenant_id, item_id, text, section) VALUES ($1, $2, $3, $4)`, [tenantId, itemId, r.text, r.section]);
      }
      if (skill) {
        await c.query(
          `INSERT INTO hub_skill_offers (tenant_id, item_id, name, when_to_use, steps) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (item_id) DO NOTHING`,
          [tenantId, itemId, skill.name, skill.when, JSON.stringify(skill.steps)]);
      }
      await c.query(
        `INSERT INTO hub_learned_items (item_id, hash, summary) VALUES ($1, $2, $3)
         ON CONFLICT (item_id) DO UPDATE SET hash = EXCLUDED.hash, summary = EXCLUDED.summary, learned_at = now()`, [itemId, hash, summary]);
    });
  }

  private readonly RULE = `SELECT r.id::text, r.item_id::text, i.project_id::text, r.text, r.original, r.section, r.status, i.title, i.trust
      FROM hub_rules r JOIN project_hub_items i ON i.id = r.item_id AND i.removed_at IS NULL`;

  rules(tenantId: string, itemIds: string[]): Promise<RuleRow[]> {
    return itemIds.length ? this.db.many(`${this.RULE} WHERE r.tenant_id = $1 AND r.item_id = ANY($2::bigint[]) ORDER BY r.id`, [tenantId, itemIds]) : Promise.resolve([]);
  }

  rule(tenantId: string, id: string): Promise<RuleRow | null> {
    return this.db.one(`${this.RULE} WHERE r.tenant_id = $1 AND r.id = $2`, [tenantId, id]);
  }

  /** Действующие правила проекта: сначала из только что изученного. */
  projectRules(tenantId: string, projectId: string, fresh: string[], limit = 220): Promise<RuleRow[]> {
    return this.db.many(
      `${this.RULE} WHERE r.tenant_id = $1 AND i.project_id = $2 AND r.status <> 'off' AND i.trust IS DISTINCT FROM 'off'
        ORDER BY (r.item_id = ANY($3::bigint[])) DESC, (i.trust = 'standard') DESC NULLS LAST, r.id DESC LIMIT $4`, [tenantId, projectId, fresh, limit]);
  }

  async setRule(id: string, userId: string, status: 'ok' | 'fixed' | 'off', text: string | null): Promise<void> {
    await this.db.query(
      `UPDATE hub_rules SET status = $3, original = CASE WHEN $4::text IS NULL THEN original ELSE COALESCE(original, text) END,
              text = COALESCE($4, text), reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [id, userId, status, text]);
  }

  /** Противоречие; если один из документов — эталон, спорить не о чем: верен он. */
  async addConflict(tenantId: string, projectId: string, a: string, b: string, topic: string, verdict: 'open' | 'a' | 'b'): Promise<void> {
    await this.db.withTransaction(async (c) => {
      const row = (await c.query(
        `INSERT INTO hub_conflicts (tenant_id, project_id, rule_a, rule_b, topic, verdict, resolved_at)
         VALUES ($1, $2, $3, $4, $5, $6::text, CASE WHEN $6::text = 'open' THEN NULL ELSE now() END) ON CONFLICT (rule_a, rule_b) DO NOTHING RETURNING id`,
        [tenantId, projectId, a, b, topic, verdict])).rows[0];
      if (row && verdict !== 'open') await c.query(`UPDATE hub_rules SET status = 'off', reviewed_at = now() WHERE id = $1`, [verdict === 'a' ? b : a]);
    });
  }

  private readonly CONFLICT = `SELECT c.id::text, c.project_id::text, c.topic, c.verdict,
        a.text AS a_text, ia.title AS a_title, ia.id::text AS a_item, b.text AS b_text, ib.title AS b_title, ib.id::text AS b_item
      FROM hub_conflicts c
      JOIN hub_rules a ON a.id = c.rule_a JOIN project_hub_items ia ON ia.id = a.item_id AND ia.removed_at IS NULL
      JOIN hub_rules b ON b.id = c.rule_b JOIN project_hub_items ib ON ib.id = b.item_id AND ib.removed_at IS NULL`;

  /** Нерешённые противоречия проектов; снятое правило или файл — спора больше нет. */
  openConflicts(tenantId: string, projectIds: string[]): Promise<ConflictRow[]> {
    return projectIds.length ? this.db.many(
      `${this.CONFLICT} WHERE c.tenant_id = $1 AND c.project_id = ANY($2::bigint[]) AND c.verdict = 'open' AND a.status <> 'off' AND b.status <> 'off'
          AND ia.trust IS DISTINCT FROM 'off' AND ib.trust IS DISTINCT FROM 'off' ORDER BY c.id LIMIT 50`, [tenantId, projectIds]) : Promise.resolve([]);
  }

  conflict(tenantId: string, id: string): Promise<ConflictRow | null> {
    return this.db.one(`${this.CONFLICT} WHERE c.tenant_id = $1 AND c.id = $2`, [tenantId, id]);
  }

  async resolveConflict(id: string, userId: string, verdict: 'a' | 'b' | 'none'): Promise<void> {
    await this.db.withTransaction(async (c) => {
      const row = (await c.query(
        `UPDATE hub_conflicts SET verdict = $2, resolved_by = $3, resolved_at = now() WHERE id = $1 AND verdict = 'open' RETURNING rule_a, rule_b`, [id, verdict, userId])).rows[0];
      if (!row || verdict === 'none') return;
      await c.query(`UPDATE hub_rules SET status = 'off', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [verdict === 'a' ? row.rule_b : row.rule_a, userId]);
      await c.query(`UPDATE hub_rules SET status = 'ok', reviewed_by = $2, reviewed_at = now() WHERE id = $1 AND status = 'new'`, [verdict === 'a' ? row.rule_a : row.rule_b, userId]);
    });
  }

  skills(tenantId: string, itemIds: string[]) {
    return itemIds.length ? this.db.many<{ id: string; item_id: string; project_id: string; name: string; when_to_use: string; steps: string[]; status: string; title: string }>(
      `SELECT s.id::text, s.item_id::text, i.project_id::text, s.name, s.when_to_use, s.steps, s.status, i.title
         FROM hub_skill_offers s JOIN project_hub_items i ON i.id = s.item_id AND i.removed_at IS NULL
        WHERE s.tenant_id = $1 AND s.item_id = ANY($2::bigint[]) AND s.status <> 'dismissed' ORDER BY s.id`, [tenantId, itemIds]) : Promise.resolve([]);
  }

  skillItem(tenantId: string, id: string) {
    return this.db.one<{ item_id: string }>(`SELECT item_id::text FROM hub_skill_offers WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
  }

  /** Занять предложение: двойное нажатие не создаст два навыка. */
  async takeSkill(id: string, status: 'created' | 'dismissed'): Promise<boolean> {
    return !!(await this.db.one(`UPDATE hub_skill_offers SET status = $2 WHERE id = $1 AND status = 'offered' RETURNING id`, [id, status]));
  }

  async reofferSkill(id: string): Promise<void> {
    await this.db.query(`UPDATE hub_skill_offers SET status = 'offered' WHERE id = $1`, [id]);
  }

  /** Запись Инфоцентра, если человек её видит (закрытая переписка — только участникам). Проект проверяет сервис. */
  item(tenantId: string, itemId: string, userId: string) {
    return this.db.one<{ id: string; project_id: string; title: string; trust: string | null; summary: string | null }>(
      `SELECT i.id::text, i.project_id::text, i.title, i.trust, l.summary FROM project_hub_items i LEFT JOIN hub_learned_items l ON l.item_id = i.id
        WHERE i.tenant_id = $1 AND i.id = $2 AND i.removed_at IS NULL AND ${hubItemVisibleSql('i', '$3')}`, [tenantId, itemId, userId]);
  }

  items(tenantId: string, ids: string[]) {
    return ids.length ? this.db.many<{ id: string; project_id: string; project: string; title: string; trust: string | null; summary: string | null }>(
      `SELECT i.id::text, i.project_id::text, p.name AS project, i.title, i.trust, l.summary
         FROM project_hub_items i JOIN projects p ON p.id = i.project_id LEFT JOIN hub_learned_items l ON l.item_id = i.id
        WHERE i.tenant_id = $1 AND i.id = ANY($2::bigint[]) AND i.removed_at IS NULL ORDER BY p.name, i.title`, [tenantId, ids]) : Promise.resolve([]);
  }

  async setTrust(tenantId: string, itemId: string, userId: string, trust: 'standard' | 'off' | null): Promise<void> {
    await this.db.query(`UPDATE project_hub_items SET trust = $3, trust_by = $4, trust_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, itemId, trust, userId]);
  }

  async createDigest(tenantId: string, userId: string, day: string, itemIds: string[], unread: UnreadRow[]): Promise<string | null> {
    const r = await this.db.one<{ id: string }>(
      `INSERT INTO hub_digests (tenant_id, user_id, day, item_ids, unread)
       SELECT $1, u.id, $3::date, $4::bigint[], $5::jsonb FROM users u WHERE u.id = $2 AND u.tenant_id = $1 AND u.is_active
       ON CONFLICT (user_id, day) DO NOTHING RETURNING id::text`, [tenantId, userId, day, itemIds, JSON.stringify(unread)]);
    return r?.id ?? null;
  }

  digest(tenantId: string, userId: string, id: string) {
    return this.db.one<{ id: string; day: string; item_ids: string[]; unread: UnreadRow[] }>(
      `SELECT id::text, day::text, item_ids::text[], unread FROM hub_digests WHERE tenant_id = $1 AND user_id = $2 AND id = $3`, [tenantId, userId, id]);
  }

  async hour(tenantId: string): Promise<number> {
    return (await this.db.one<{ h: number }>(`SELECT hub_learn_hour AS h FROM tenants WHERE id = $1`, [tenantId]))?.h ?? 19;
  }

  async setHour(tenantId: string, hour: number): Promise<void> {
    await this.db.query(`UPDATE tenants SET hub_learn_hour = $2 WHERE id = $1`, [tenantId, hour]);
  }
}
