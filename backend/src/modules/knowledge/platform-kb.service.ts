import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';
import { KnowledgeRepository } from './knowledge.repository';
import { KnowledgeService } from './knowledge.service';
import { applyKbFix, KB_FIXES } from './platform-kb-fixes';
import { kbForReferral, REFERRAL_KB_SLUGS } from './platform-kb-referral';
import { onCompanyReferralLive, companyReferralLive } from '../billing/company-referral';

/** Приставка регламента в пространстве платформы: по ней поиск отличает общую базу от своих документов. */
export const KB_PREFIX = 'База знаний QEVO · ';
/** Потолок файла: самый большой файл Бориса (QEVO_APP_RAZDELY) — 470 тыс. знаков. */
export const KB_MAX_CHARS = 1_200_000;

interface KbRow {
  id: string; slug: string; version: number; title: string; file_name: string; status: string;
  regulation_id: string | null; note: string | null; created_by_name: string | null; created_at: Date; chars: number;
}

/** Имя файла → ключ: «01_fokus_dnya.md» → «01_fokus_dnya». */
export function kbSlug(fileName: string): string | null {
  const s = String(fileName ?? '').trim().replace(/\.(md|txt|markdown)$/i, '').toLowerCase()
    .replace(/[^a-z0-9а-яё_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 120);
  return s.length >= 2 ? s : null;
}
/** Заголовок — первая строка «# …», иначе имя файла. */
export function kbTitle(body: string, fileName: string): string {
  const head = body.split('\n').find((l) => /^#\s+\S/.test(l));
  return (head ? head.replace(/^#\s+/, '') : fileName.replace(/\.(md|txt|markdown)$/i, '')).trim().slice(0, 180);
}

/**
 * #5239 п. 5: «База знаний для всех». Файл → новая версия (прежняя остаётся для отката) →
 * регламент в пространстве платформы → индекс один раз. Бот в любом пространстве ищет по
 * своему справочнику и по этой базе (anthill how_to).
 */
@Injectable()
export class PlatformKbService implements OnApplicationBootstrap {
  private readonly log = new Logger('PlatformKb');

  constructor(
    private readonly db: DbService,
    private readonly knowledge: KnowledgeService,
    private readonly kRepo: KnowledgeRepository,
  ) {}

  onApplicationBootstrap(): void {
    if (!runsBackground() || process.env.NODE_ENV === 'test') return;
    // сначала правки фактов, потом тексты акции: обе правят один файл и не должны спорить
    const fixes = this.applyFixes();
    onCompanyReferralLive(() => { if (companyReferralLive()) void fixes.then(() => this.applyReferral()); });
  }

  /** #5755: в день запуска акции — новая версия файлов, где она описана. Повторно ничего не меняет. */
  async applyReferral(): Promise<number> {
    let n = 0;
    for (const slug of REFERRAL_KB_SLUGS) {
      try {
        const cur = await this.db.one<{ body: string; file_name: string }>(`SELECT body, file_name FROM platform_kb WHERE slug=$1 AND status='active'`, [slug]);
        const text = cur ? kbForReferral(slug, cur.body) : null;
        if (!cur || !text || text.trim() === cur.body.trim()) continue;
        await this.publish({ fileName: cur.file_name, text, note: '#5755: месяц за приведённую компанию вместо «6 коллег»', by: { pcId: null, name: 'Обновление QEVO' } });
        n++;
      } catch (e) { this.log.warn(`акция, ${slug}: ${(e as Error).message}`); }
    }
    return n;
  }

  /** Правки фактов из platform-kb-fixes: новая версия файла обычным путём — видна в истории, есть откат. */
  async applyFixes(): Promise<number> {
    let n = 0;
    for (const fix of KB_FIXES) {
      try {
        const cur = await this.db.one<{ body: string; file_name: string }>(
          `SELECT body, file_name FROM platform_kb WHERE slug=$1 AND status='active'`, [fix.slug]);
        const body = cur ? applyKbFix(cur.body, fix) : null;
        if (!cur || !body) continue;
        const r = await this.publish({ fileName: cur.file_name, text: body, note: fix.note, by: { pcId: null, name: 'Обновление QEVO' } });
        this.log.log(`${fix.slug}: версия ${r.version} — ${fix.note}`);
        n++;
      } catch (e) { this.log.warn(`правка ${fix.slug}: ${(e as Error).message}`); }
    }
    return n;
  }

  /** Пространство платформы (QEVO TEAM) и его владелец — хозяин регламентов. */
  async platform(): Promise<{ tenantId: string; ownerId: string } | null> {
    const r = await this.db.one<{ tenant_id: string; owner_id: string }>(
      `SELECT t.id::text AS tenant_id, (SELECT u.id::text FROM users u JOIN roles r ON r.id = u.role_id
              WHERE u.tenant_id = t.id AND r.code = 'owner' AND u.is_active ORDER BY u.id LIMIT 1) AS owner_id
         FROM tenants t WHERE t.is_platform ORDER BY t.id LIMIT 1`);
    return r?.owner_id ? { tenantId: r.tenant_id, ownerId: r.owner_id } : null;
  }

  /** Поиск бота по общей базе — из любого пространства (how_to). Регламенты без проекта: границы доступа нет. */
  async search(q: string, k = 4) {
    const p = await this.platform();
    if (!p) return [];
    const hits = await this.knowledge.memory(p.tenantId, q, { userId: p.ownerId, role: 'owner' }, { types: ['regulation'], titlePrefix: [KB_PREFIX] }, k).catch(() => []);
    return hits.filter((h) => h.sourceType === 'regulation' && String(h.title ?? '').startsWith(KB_PREFIX)).slice(0, k)
      .map((h) => ({ ...h, title: String(h.title).slice(KB_PREFIX.length) }));
  }

  list() {
    return this.db.many<KbRow>(
      `SELECT id::text, slug, version, title, file_name, status, regulation_id::text, note, created_by_name, created_at, length(body) AS chars
         FROM platform_kb k
        WHERE status = 'active' ORDER BY file_name`);
  }

  versions(slug: string) {
    return this.db.many<KbRow>(
      `SELECT id::text, slug, version, title, file_name, status, regulation_id::text, note, created_by_name, created_at, length(body) AS chars
         FROM platform_kb WHERE slug = $1 ORDER BY version DESC`, [slug]);
  }

  async file(slug: string, version?: number) {
    const r = await this.db.one<KbRow & { body: string }>(
      `SELECT id::text, slug, version, title, file_name, status, body, created_at, created_by_name, length(body) AS chars
         FROM platform_kb WHERE slug = $1 AND ($2::int IS NULL AND status = 'active' OR version = $2::int)
        ORDER BY version DESC LIMIT 1`, [slug, version ?? null]);
    if (!r) throw AppException.notFound('Файла нет в базе знаний');
    return r;
  }

  /** Загрузить файл: новая версия становится действующей, прежняя — для отката. */
  async publish(input: { fileName: string; text: string; note?: string | null; by: { pcId: string | null; name: string | null } }) {
    const slug = kbSlug(input.fileName);
    if (!slug) throw AppException.validation('Назовите файл: например 01_fokus_dnya.md');
    const body = String(input.text ?? '').replace(/\r\n/g, '\n').trim();
    if (body.length < 20) throw AppException.validation('Файл пустой');
    if (body.length > KB_MAX_CHARS) throw AppException.validation('Файл больше 1,2 млн знаков — разделите его на части');
    const cur = await this.db.one<{ body: string; version: number }>(`SELECT body, version FROM platform_kb WHERE slug=$1 AND status='active'`, [slug]);
    if (cur && cur.body === body) return { slug, version: cur.version, unchanged: true };
    const title = kbTitle(body, input.fileName);
    const row = await this.db.withTransaction(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('platform_kb:' || $1::text))`, [slug]);
      await c.query(`UPDATE platform_kb SET status='old' WHERE slug=$1 AND status='active'`, [slug]);
      return (await c.query<{ version: number }>(
        `INSERT INTO platform_kb (slug, version, title, file_name, body, status, note, created_by_pc, created_by_name)
         VALUES ($1::text, coalesce((SELECT max(version) FROM platform_kb WHERE slug=$1::text), 0) + 1, $2, $3, $4, 'active', $5, $6, $7)
         RETURNING version`,
        [slug, title, input.fileName.slice(0, 200), body, input.note ?? null, input.by.pcId, input.by.name])).rows[0];
    });
    await this.sync(slug);
    return { slug, version: row.version, unchanged: false };
  }

  /** Вернуть прежнюю версию файла. */
  async rollback(slug: string, version: number) {
    const r = await this.db.one<{ id: string }>(`SELECT id::text FROM platform_kb WHERE slug=$1 AND version=$2`, [slug, version]);
    if (!r) throw AppException.notFound('Такой версии нет');
    await this.db.withTransaction(async (c) => {
      await c.query(`UPDATE platform_kb SET status='old' WHERE slug=$1 AND status IN ('active','removed')`, [slug]);
      await c.query(`UPDATE platform_kb SET status='active' WHERE id=$1`, [r.id]);
    });
    await this.sync(slug);
    return { slug, version };
  }

  /** Убрать файл: бот перестаёт его читать, версии остаются — вернуть можно откатом. */
  async remove(slug: string) {
    const n = await this.db.query(`UPDATE platform_kb SET status='removed' WHERE slug=$1 AND status='active'`, [slug]);
    if (!n.rowCount) throw AppException.notFound('Файла нет в базе знаний');
    await this.sync(slug);
    return { slug, removed: true };
  }

  /**
   * Действующая версия → регламент пространства платформы (заголовок с приставкой) → индекс.
   * Прежний регламент файла убирается вместе с кусками поиска.
   */
  private async sync(slug: string): Promise<void> {
    const p = await this.platform();
    if (!p) { this.log.warn('нет пространства платформы — база знаний не проиндексирована'); return; }
    const olds = await this.db.many<{ regulation_id: string }>(
      `SELECT DISTINCT regulation_id::text FROM platform_kb WHERE slug=$1 AND regulation_id IS NOT NULL`, [slug]);
    const active = await this.db.one<{ id: string; title: string; body: string; regulation_id: string | null }>(
      `SELECT id::text, title, body, regulation_id::text FROM platform_kb WHERE slug=$1 AND status='active'`, [slug]);
    let keep: string | null = null;
    if (active) {
      const title = KB_PREFIX + active.title;
      const reuse = olds.map((o) => o.regulation_id)[0] ?? null;
      const exists = reuse ? await this.db.one<{ id: string }>(`SELECT id::text FROM regulations WHERE tenant_id=$1 AND id=$2`, [p.tenantId, reuse]) : null;
      if (exists) {
        await this.db.query(`UPDATE regulations SET title=$3, body=$4, updated_at=now(), is_system=TRUE WHERE tenant_id=$1 AND id=$2`, [p.tenantId, exists.id, title, active.body]);
        keep = exists.id;
      } else {
        const c = await this.db.one<{ id: string }>(
          `INSERT INTO regulations (tenant_id, title, body, created_by, is_system) VALUES ($1,$2,$3,$4,TRUE) RETURNING id::text`,
          [p.tenantId, title, active.body, p.ownerId]);
        keep = c?.id ?? null;
      }
      if (keep) {
        await this.db.query(`UPDATE platform_kb SET regulation_id=$2 WHERE slug=$1`, [slug, keep]);
        await this.kRepo.deleteBySource(p.tenantId, 'regulation', keep);
        this.knowledge.enqueue(p.tenantId, 'regulation', keep);
      }
    }
    for (const o of olds) {
      if (o.regulation_id === keep) continue;
      await this.kRepo.deleteBySource(p.tenantId, 'regulation', o.regulation_id);
      await this.db.query(`DELETE FROM regulations WHERE tenant_id=$1 AND id=$2`, [p.tenantId, o.regulation_id]);
    }
    if (!active) await this.db.query(`UPDATE platform_kb SET regulation_id=NULL WHERE slug=$1`, [slug]);
  }
}
