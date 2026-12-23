/**
 * #5228, этап 2: настройки ИИ-помощи (А4) и выборка вкладки «От QEVO» (А3) — чистым SQL,
 * без Nest-модулей: счётчик вкладки нужен и центру уведомлений, а зависимость модулей
 * друг от друга замкнула бы их по кругу.
 */
import { DbService } from '../../database/db.service';

export interface AiHelpPrefs {
  catcherOn: boolean; meetingOn: boolean; selfOn: boolean;
  frequency: 'rare' | 'normal' | 'often';
  /** конец рабочего дня «ЧЧ:ММ»; null — из «Рабочего времени» пространства (18:00) */
  workEnd: string | null;
  rareChats: string[];
}
export interface AiHelpSpace {
  allOff: boolean; clientChats: boolean; excludedChats: string[]; excludedProjects: string[];
}

export const DEFAULT_PREFS: AiHelpPrefs = { catcherOn: true, meetingOn: true, selfOn: true, frequency: 'normal', workEnd: null, rareChats: [] };
export const DEFAULT_SPACE: AiHelpSpace = { allOff: false, clientChats: false, excludedChats: [], excludedProjects: [] };

/** Не больше 5 карточек в день на человека (А3, А5). */
export const INBOX_PER_DAY = 5;
/** Неразобранная карточка через 3 дня уходит в архив вкладки (А3). */
export const INBOX_ARCHIVE_DAYS = 3;

export async function prefsOf(db: DbService, tenantId: string, userId: string): Promise<AiHelpPrefs> {
  const r = await db.one<{ catcher_on: boolean; meeting_on: boolean; self_on: boolean; frequency: string; work_end: string | null; rare_chats: string[] }>(
    `SELECT catcher_on, meeting_on, self_on, frequency, work_end, rare_chats::text[] FROM ai_help_prefs WHERE tenant_id=$1 AND user_id=$2`,
    [tenantId, userId]).catch(() => null);
  if (!r) return { ...DEFAULT_PREFS };
  const f = r.frequency === 'rare' || r.frequency === 'often' ? r.frequency : 'normal';
  return { catcherOn: r.catcher_on, meetingOn: r.meeting_on, selfOn: r.self_on, frequency: f, workEnd: r.work_end, rareChats: r.rare_chats ?? [] };
}

export async function spaceOf(db: DbService, tenantId: string): Promise<AiHelpSpace> {
  const r = await db.one<{ all_off: boolean; client_chats: boolean; excluded_chats: string[]; excluded_projects: string[] }>(
    `SELECT all_off, client_chats, excluded_chats::text[], excluded_projects::text[] FROM ai_help_space WHERE tenant_id=$1`, [tenantId]).catch(() => null);
  return r ? { allOff: r.all_off, clientChats: r.client_chats, excludedChats: r.excluded_chats ?? [], excludedProjects: r.excluded_projects ?? [] } : { ...DEFAULT_SPACE };
}

export interface InboxRef { kind: 'fact' | 'mdraft'; id: string; shownAt: Date }

/**
 * Что сейчас во вкладке «От QEVO» у человека.
 * Кандидаты: плашка из чата, которую не разобрали за сутки; договорённость из созвона, если
 * протокол никто не открыл за сутки (организатору). Новые добавляются, пока за сегодня
 * показано меньше 5, — самые срочные по сроку. Показанная 3 дня назад и не тронутая — в архив.
 */
export async function qevoInbox(db: DbService, tenantId: string, userId: string): Promise<{ active: InboxRef[]; archive: InboxRef[] }> {
  const [space, prefs] = await Promise.all([spaceOf(db, tenantId), prefsOf(db, tenantId, userId)]);
  if (space.allOff) return { active: [], archive: [] };
  // кандидаты, ещё не показанные во вкладке
  const fresh = await db.many<{ kind: 'fact' | 'mdraft'; id: string }>(
    `SELECT kind, id FROM (
       SELECT 'fact'::text AS kind, f.id::text AS id, f.due_at AS due
         FROM ai_facts f
        WHERE f.tenant_id=$1 AND f.status='open' AND f.source_kind='message' AND f.created_at < now() - interval '1 day'
          AND f.created_at > now() - interval '4 days'
          AND $3::boolean AND (f.author_id=$2 OR f.assignee_id=$2 OR $2 = ANY(f.candidates) OR $2 = ANY(f.watchers))
       UNION ALL
       -- #5316 (Б4): одинаковые договорённости одного созвона — одной карточкой
       SELECT kind, id, due FROM (SELECT DISTINCT ON (d.meeting_id, lower(regexp_replace(d.title, '[^[:alnum:]]+', ' ', 'g')))
              'mdraft'::text AS kind, d.id::text AS id, d.deadline_at AS due
         FROM meeting_task_drafts d JOIN meetings m ON m.id = d.meeting_id AND m.tenant_id = d.tenant_id
        WHERE d.tenant_id=$1 AND d.status='pending' AND m.created_by=$2 AND m.protocol_opened_at IS NULL
          AND d.created_at < now() - interval '1 day' AND d.created_at > now() - interval '4 days' AND $4::boolean
        ORDER BY d.meeting_id, lower(regexp_replace(d.title, '[^[:alnum:]]+', ' ', 'g')), (d.assignee_id IS NULL), d.id) md
     ) c
     WHERE (c.due IS NULL OR c.due > now()) -- #5496 п. 3: прошедший срок не предлагаем
       AND NOT EXISTS (SELECT 1 FROM ai_inbox_shown s WHERE s.user_id=$2 AND s.kind=c.kind AND s.ref_id=c.id::bigint)
     ORDER BY c.due NULLS LAST, c.id LIMIT 50`,
    [tenantId, userId, prefs.catcherOn, prefs.meetingOn]).catch(() => []);
  const today = await db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM ai_inbox_shown WHERE tenant_id=$1 AND user_id=$2
        AND (shown_at AT TIME ZONE 'Europe/Moscow')::date = (now() AT TIME ZONE 'Europe/Moscow')::date`, [tenantId, userId]);
  const room = Math.max(0, INBOX_PER_DAY - (today?.n ?? 0));
  for (const c of fresh.slice(0, room)) {
    await db.query(`INSERT INTO ai_inbox_shown (tenant_id, user_id, kind, ref_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [tenantId, userId, c.kind, c.id]);
  }
  // показанные и всё ещё ждущие решения
  // #5316: в архив — и показанное 3 дня назад, и всё, что появилось больше 1 + 3 дней назад
  // (договорённости созвонов от 17.11 висели в декабре: показаны впервые недавно)
  const rows = await db.many<{ kind: 'fact' | 'mdraft'; id: string; shown_at: Date; born: Date | null; late: boolean | null }>(
    `SELECT s.kind, s.ref_id::text AS id, s.shown_at,
            CASE WHEN s.kind='fact' THEN (SELECT f.due_at < now() FROM ai_facts f WHERE f.id=s.ref_id)
                 ELSE (SELECT d.deadline_at < now() FROM meeting_task_drafts d WHERE d.id=s.ref_id) END AS late,
            CASE WHEN s.kind='fact' THEN (SELECT f.created_at FROM ai_facts f WHERE f.id=s.ref_id)
                 ELSE (SELECT d.created_at FROM meeting_task_drafts d WHERE d.id=s.ref_id) END AS born
       FROM ai_inbox_shown s
      WHERE s.tenant_id=$1 AND s.user_id=$2 AND (
        (s.kind='fact' AND EXISTS (SELECT 1 FROM ai_facts f WHERE f.id=s.ref_id AND f.status='open'))
        OR (s.kind='mdraft' AND EXISTS (SELECT 1 FROM meeting_task_drafts d JOIN meetings m ON m.id=d.meeting_id
              WHERE d.id=s.ref_id AND d.status='pending' AND m.protocol_opened_at IS NULL)))
      ORDER BY s.shown_at DESC`, [tenantId, userId]);
  const edge = Date.now() - INBOX_ARCHIVE_DAYS * 86_400_000;
  const bornEdge = edge - 86_400_000;
  const map = (r: { kind: 'fact' | 'mdraft'; id: string; shown_at: Date }): InboxRef => ({ kind: r.kind, id: r.id, shownAt: r.shown_at });
  const fresh2 = (r: { shown_at: Date; born: Date | null; late: boolean | null }) =>
    !r.late && new Date(r.shown_at).getTime() >= edge && (!r.born || new Date(r.born).getTime() >= bornEdge);
  return {
    active: rows.filter(fresh2).map(map),
    archive: rows.filter((r) => !fresh2(r)).map(map),
  };
}

/** Счётчик вкладки и пункта меню «Входящие». */
export async function qevoInboxCount(db: DbService, tenantId: string, userId: string): Promise<number> {
  return (await qevoInbox(db, tenantId, userId).catch(() => ({ active: [] }))).active.length;
}
