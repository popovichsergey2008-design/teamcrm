import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { hubItemVisibleSql } from '../../common/access/project-visibility';
import { safeFetch, UnsafeUrlError } from '../../common/net/safe-fetch';
import { DbService } from '../../database/db.service';
import { AiPlanService } from '../ai-plan/ai-plan.service';
import { FilesService } from '../files/files.service';
import { extractText, MAX_FILE_BYTES } from '../knowledge/file-text';
import { closedReason, sourceOf } from './link-rules';
import { PageShooter } from './page-shot';

/** Заходов на страницы в сутки на компанию: свой браузер ничего не стоит, но занимает сервер. */
const PER_TENANT_DAY = 150;
const DOC_TYPES = /^(?:text\/|application\/(?:pdf|json|octet-stream|vnd\.openxmlformats|msword|vnd\.ms-|zip|x-zip))/i;
const MAX_BODY = 60_000;

export interface OpenedShot { fileId: string; name: string; view: 'pc' | 'phone' }
export interface Opened { url: string; kind: 'page' | 'doc'; title: string; text: string; shots: OpenedShot[]; at: string; closed: string | null }
export interface SnapshotRow { url: string; title: string | null; body: string; shots: OpenedShot[]; taken_at: Date }

/** #5758: открыть ссылку из задачи и вернуть её текст и снимки. Только чтение, без входа и нажатий. */
@Injectable()
export class LinkReader {
  private readonly log = new Logger('LinkReader');

  constructor(
    private readonly db: DbService,
    private readonly files: FilesService,
    private readonly plan: AiPlanService,
    private readonly shooter: PageShooter,
  ) {}

  async open(tenantId: string, taskId: string, userId: string, url: string, o: { stamp: string; pcParts: number; feature: string }): Promise<Opened> {
    const at = new Date().toISOString();
    const src = sourceOf(url);
    const closed = (why: string): Opened => ({ url, kind: src.kind, title: '', text: '', shots: [], at, closed: why });
    if ((await this.today(tenantId, o.feature)) >= PER_TENANT_DAY) return closed('на сегодня лимит проверок страниц исчерпан');
    const got = src.kind === 'doc' ? await this.doc(src) : await this.page(tenantId, taskId, userId, url, o);
    await this.plan.commitWeb(tenantId, null, {
      userId, requestId: randomUUID(), feature: o.feature, provider: src.kind === 'doc' ? 'fetch' : 'chromium',
      webRequests: 0, pagesFetched: 1, bytes: Buffer.byteLength(got.text ?? ''), credits: 0,
    }).catch((e) => this.log.warn(`учёт: ${(e as Error).message}`));
    return got.closed ? closed(got.closed) : { url, kind: src.kind, title: got.title ?? '', text: got.text ?? '', shots: got.shots ?? [], at, closed: null };
  }

  private async today(tenantId: string, feature: string): Promise<number> {
    return Number((await this.db.one<{ n: string }>(
      `SELECT count(*)::text AS n FROM ai_usage WHERE tenant_id = $1 AND feature = $2 AND created_at > now() - interval '1 day'`, [tenantId, feature]))?.n ?? 0);
  }

  private async page(tenantId: string, taskId: string, userId: string, url: string, o: { stamp: string; pcParts: number }): Promise<Partial<Opened>> {
    let why: string | null = null;
    const got = await this.shooter.look(url, {
      stamp: o.stamp, pcParts: o.pcParts,
      worth: (p) => { why = closedReason({ ...p, asked: url }); return !why; },
    });
    if ('error' in got) return { closed: got.error.charAt(0).toLowerCase() + got.error.slice(1) };
    if (why) return { closed: why };
    const host = new URL(got.finalUrl).hostname;
    const shots: OpenedShot[] = [];
    for (const s of got.shots) {
      const name = `Снимок ${host}, ${s.view === 'phone' ? 'телефон' : 'компьютер'}${s.total > 1 ? ` ${s.part} из ${s.total}` : ''}.jpg`;
      // файл задачи — права задачи; во вкладку «Файлы» не кладём: это наш снимок, а не работа исполнителя
      const f = await this.files.upload({ tenantId, userId, buffer: s.jpeg, fileName: name, contentType: 'image/jpeg', ownerKind: 'task_attachment', ownerId: taskId })
        .catch((e) => { this.log.warn(`снимок ${url}: ${(e as Error).message}`); return null; });
      if (f) shots.push({ fileId: String(f.id), name, view: s.view });
    }
    return { title: got.title, text: got.text.slice(0, MAX_BODY), shots };
  }

  private async doc(src: { fetch: string; name: string; yandex?: boolean }): Promise<Partial<Opened>> {
    try {
      let url = src.fetch;
      if (src.yandex) {
        const j = await safeFetch(url, { types: /json/i });
        url = String((JSON.parse(j.body || '{}') as { href?: string }).href ?? '');
        if (!url) return { closed: 'документ закрыт или удалён' };
      }
      const p = await safeFetch(url, { raw: true, maxBytes: MAX_FILE_BYTES, timeoutMs: 20_000, maxRedirects: 5, types: DOC_TYPES });
      if (p.status === 401 || p.status === 403) return { closed: 'документ закрыт: нет доступа по ссылке' };
      if (p.status >= 400) return { closed: `документ не открылся (ответ ${p.status})` };
      if (p.truncated) return { closed: 'документ слишком большой' };
      // вместо документа пришла страница входа или предупреждение — доступа по ссылке нет
      if (/^text\/html/i.test(p.contentType)) return { closed: 'документ закрыт: нет доступа по ссылке' };
      const name = src.name || decodeURIComponent(/[?&]filename=([^&]+)/.exec(p.url)?.[1] ?? '');
      const text = (await extractText(p.raw ?? Buffer.alloc(0), name, p.contentType))?.text?.trim() ?? '';
      return text ? { title: name, text: text.slice(0, MAX_BODY) } : { closed: 'в документе не нашлось текста' };
    } catch (e) {
      const msg = e instanceof UnsafeUrlError ? e.message : 'документ не открылся';
      return { closed: /^Это не страница/.test(msg) ? 'по ссылке не документ' : msg.charAt(0).toLowerCase() + msg.slice(1) };
    }
  }

  // ── исходный вид ──

  snapshots(tenantId: string, taskId: string): Promise<SnapshotRow[]> {
    return this.db.many<SnapshotRow>(`SELECT url, title, body, shots, taken_at FROM task_link_snapshots WHERE tenant_id = $1 AND task_id = $2 ORDER BY id`, [tenantId, taskId]);
  }

  async saveSnapshot(tenantId: string, taskId: string, o: Opened): Promise<void> {
    await this.db.query(
      `INSERT INTO task_link_snapshots (tenant_id, task_id, url, title, body, shots) VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (task_id, url) DO NOTHING`,
      [tenantId, taskId, o.url, o.title.slice(0, 300), o.text, JSON.stringify(o.shots)]);
  }

  /** Пояс компании: дата на снимке и в итоге — по нему. */
  async timezone(tenantId: string): Promise<string> {
    return (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM tenants WHERE id = $1`, [tenantId]))?.tz || 'Europe/Moscow';
  }

  /** Файлы и заметки Инфоцентра проекта, которые видит постановщик: в ТЗ их называют по имени. */
  hubDocs(tenantId: string, projectId: string, viewerId: string): Promise<{ id: string; title: string; kind: string; file_id: string | null; file_name: string | null; content_type: string | null; body: string | null; url: string | null }[]> {
    return this.db.many(
      `SELECT i.id::text, i.title, i.kind, i.file_id::text, f.file_name, f.content_type, i.body, i.url
         FROM project_hub_items i LEFT JOIN files f ON f.id = i.file_id
        WHERE i.tenant_id = $1 AND i.project_id = $2 AND i.removed_at IS NULL AND i.kind IN ('file', 'note', 'link') AND ${hubItemVisibleSql('i', '$3')}
        ORDER BY i.id DESC LIMIT 500`, [tenantId, projectId, viewerId]);
  }
}
