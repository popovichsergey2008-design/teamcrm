import { mergeDuplicateDrafts } from './draft-dedupe';
import { meetingVisibleSql, ProjectViewer, viewerParams } from '../../common/access/project-visibility';
import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { Reply } from './transcript.util';
import { SHORT_CALL_SEC } from './meeting-recap-rules';

/** Пункт итогов с источником: текст, секунда записи, кто произнёс. */
export interface SourcedLine { text: string; sec: number | null; speaker?: string | null; speakerUserId?: string | null }

export interface MeetingRow {
  id: string; tenant_id: string; project_id: string | null; title: string;
  happened_at: Date | null; source: string; file_id: string | null; duration_sec: number | null;
  status: string; error: string | null; created_by: string | null; created_at: Date;
}

export interface DraftRow {
  id: string; meeting_id: string; title: string; description: string | null;
  assignee_id: string | null; assignee_hint: string | null; project_id: string | null;
  project_hint: string | null; column_id: string | null; column_hint: string | null;
  author_id: string | null; author_hint: string | null;
  deadline_at: Date | null; quote: string | null; status: string; task_id: string | null;
  source_sec?: string | null; source_speaker?: string | null; confidence?: string | null;
  priority?: string | null; edited_fields?: string[]; error_message?: string | null;
  /** теги черновика (#4604): null — ещё не подбирали */
  tag_ids?: string[] | null; ai_tag_ids?: string[] | null;
}

/**
 * Проект чата, из которого начали созвон (#4659): чат самого проекта или группа/канал,
 * привязанные к проекту. Ожидает алиас `m` (meetings).
 */
export const MEETING_CHAT_PROJECT = `(SELECT COALESCE(mc.project_id, mc.linked_project_id) FROM chats mc
   WHERE mc.id = m.chat_id AND mc.tenant_id = m.tenant_id)`;

@Injectable()
export class MeetingsRepository {
  constructor(private readonly db: DbService) {}

  create(i: {
    tenantId: string; projectId: string | null; title: string; happenedAt: string | null;
    source: string; fileId: string | null; createdBy: string | null;
    /** Чат, из которого начали созвон: туда после разбора придёт карточка с итогом. */
    chatId?: string | null;
  }) {
    return this.db.one<MeetingRow>(
      `INSERT INTO meetings (tenant_id, project_id, title, happened_at, source, file_id, created_by, chat_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [i.tenantId, i.projectId, i.title, i.happenedAt, i.source, i.fileId, i.createdBy, i.chatId ?? null],
    ).then(async (row) => {
      // Связь с чатом — и в общей таблице связей, и в журнале чата: сайдбар
      // покажет мит в блоке «Миты», история — «начал(а) созвон».
      if (row && i.chatId) {
        await this.db.query(
          `INSERT INTO conversation_links (tenant_id, chat_id, entity_type, entity_id, relation_type, created_by)
           VALUES ($1,$2,'meeting',$3,'source',$4) ON CONFLICT DO NOTHING`,
          [i.tenantId, i.chatId, row.id, i.createdBy],
        ).catch(() => undefined);
        await this.db.query(
          `INSERT INTO chat_audit (tenant_id, chat_id, actor_id, action, detail)
           VALUES ($1,$2,$3,'call_started',$4::jsonb)`,
          [i.tenantId, i.chatId, i.createdBy, JSON.stringify({ meetingId: String(row.id), title: i.title })],
        ).catch(() => undefined);
      }
      return row;
    }) as Promise<MeetingRow>;
  }

  /**
   * Карточка итога в чат, из которого начали созвон.
   *
   * Пишем сообщением без автора (системная строка) — итог принадлежит разговору,
   * а не человеку. Тело остаётся человекочитаемым: в письмах и выгрузках карточек нет,
   * а `meeting_id` даёт интерфейсу развернуть его в сводку с кнопкой «Открыть разбор».
   */
  async postMeetingCard(tenantId: string, chatId: string, meetingId: string, body: string): Promise<string | null> {
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO chat_messages (tenant_id, chat_id, author_id, body, meeting_id)
       VALUES ($1,$2,NULL,$3,$4) RETURNING id`,
      [tenantId, chatId, body.slice(0, 4000), meetingId],
    );
    await this.db.query(`UPDATE chats SET last_message_at=now() WHERE id=$1`, [chatId]);
    return row?.id ?? null;
  }

  /** Кому показать карточку: участники чата (у проектного — вся команда). */
  async chatAudience(tenantId: string, chatId: string): Promise<string[]> {
    const rows = await this.db.many<{ user_id: string }>(
      `SELECT m.user_id::text FROM chat_members m WHERE m.chat_id=$1
        UNION
       SELECT u.id::text FROM users u
        WHERE u.tenant_id=$2 AND EXISTS (SELECT 1 FROM chats c WHERE c.id=$1 AND c.kind='project')`,
      [chatId, tenantId],
    );
    return rows.map((r) => String(r.user_id));
  }

  get(tenantId: string, id: string) {
    return this.db.one<MeetingRow>(`SELECT * FROM meetings WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  }

  /** Список — только видимые встречи (ТЗ-21, этап 0): закрытый проект и чужой созвон не показываем. */
  list(tenantId: string, viewer: ProjectViewer) {
    return this.db.many<MeetingRow & {
      drafts_pending: number; tasks_created: number; review_status: string | null;
      review_owner_id: string | null; review_owner_name: string | null;
      confirm_total: number; confirm_done: number;
    }>(
      `SELECT m.*, (SELECT count(*)::int FROM meeting_task_drafts d
                     WHERE d.meeting_id=m.id AND d.status IN ('pending','failed')) AS drafts_pending,
              (SELECT count(*)::int FROM meeting_task_drafts d
                     WHERE d.meeting_id=m.id AND d.task_id IS NOT NULL) AS tasks_created,
              -- разбор итогов после звонка (ТЗ-22): «не разобраны» / «обработаны»
              (SELECT r.status FROM meeting_postcall_reviews r WHERE r.meeting_id = m.id) AS review_status,
              -- разбирает итоги только хозяин встречи: остальным «не разобраны» читалось как
              -- «ИИ не разобрал» (19.10), поэтому им показываем, у кого итоги
              (SELECT r.owner_id::text FROM meeting_postcall_reviews r WHERE r.meeting_id = m.id) AS review_owner_id,
              (SELECT u.full_name FROM meeting_postcall_reviews r JOIN users u ON u.id = r.owner_id
                WHERE r.meeting_id = m.id) AS review_owner_name,
              -- #4902, п. 11: «подтверждено 7 из 10» вместо «Итоги не разобраны»
              (SELECT count(*)::int FROM meeting_task_drafts d
                WHERE d.meeting_id=m.id AND d.status <> 'rejected') AS confirm_total,
              (SELECT count(*)::int FROM meeting_task_drafts d
                WHERE d.meeting_id=m.id AND d.status <> 'rejected' AND d.confirm_state = 'taken') AS confirm_done
         FROM meetings m WHERE m.tenant_id=$1
          AND ${meetingVisibleSql('m', { user: '$2', all: '$3', client: '$4' })}
          -- #4902, п. 10: звонок короче 2 минут без единой реплики — случайный дозвон, не встреча.
          -- Не удаляем: запись и строка остаются, просто не засоряют список.
          AND NOT (m.source = 'call' AND m.duration_sec IS NOT NULL AND m.duration_sec < ${SHORT_CALL_SEC}
                   AND NOT EXISTS (SELECT 1 FROM meeting_segments s WHERE s.meeting_id = m.id))
        ORDER BY m.created_at DESC LIMIT 100`,
      [tenantId, ...viewerParams(viewer)],
    );
  }

  /** Видна ли встреча человеку — для карточки, черновиков задач и повторного разбора. */
  async visible(tenantId: string, id: string, viewer: ProjectViewer): Promise<boolean> {
    const row = await this.db.one<{ ok: boolean }>(
      `SELECT ${meetingVisibleSql('m', { user: '$3', all: '$4', client: '$5' })} AS ok
         FROM meetings m WHERE m.tenant_id=$1 AND m.id=$2`,
      [tenantId, id, ...viewerParams(viewer)],
    );
    return !!row?.ok;
  }

  /** Встреча черновика задачи — чтобы проверить доступ по черновику. */
  async meetingOfDraft(tenantId: string, draftId: string): Promise<string | null> {
    const row = await this.db.one<{ meeting_id: string }>(
      `SELECT d.meeting_id FROM meeting_task_drafts d JOIN meetings m ON m.id = d.meeting_id
        WHERE m.tenant_id=$1 AND d.id=$2`,
      [tenantId, draftId],
    );
    return row ? String(row.meeting_id) : null;
  }

  /** #4772: обработка не двигалась дольше `minutes` — значит, оборвалась. */
  stuck(minutes: number): Promise<{ id: string; tenant_id: string; status: string }[]> {
    return this.db.many(
      `SELECT id::text, tenant_id::text, status FROM meetings
        WHERE status IN ('queued', 'transcribing', 'analyzing') AND updated_at < now() - make_interval(mins => $1)
        ORDER BY id LIMIT 20`,
      [minutes],
    );
  }

  async setStatus(id: string, status: string, error: string | null = null): Promise<void> {
    await this.db.query(`UPDATE meetings SET status=$2, error=$3, updated_at=now() WHERE id=$1`, [id, status, error]);
  }
  /** Сведённая запись созвона — как «исходный файл» встречи: её играет проигрыватель. */
  async setFile(id: string, fileId: string): Promise<void> {
    await this.db.query(`UPDATE meetings SET file_id = $2 WHERE id = $1`, [id, fileId]);
  }

  /**
   * Обещание из той же реплики, что и поручение (ТЗ-25, §38): охотник за обещаниями нашёл
   * его в стенограмме правилами — теперь оно отслеживается задачей, а не само по себе.
   */
  async linkCommitment(tenantId: string, meetingId: string, sec: number, taskId: string): Promise<void> {
    await this.db.query(
      `UPDATE commitments SET linked_task_id = $4, status = 'tracked', updated_at = now()
        WHERE tenant_id = $1 AND source_type = 'meeting' AND source_id = $2::bigint
          AND linked_task_id IS NULL AND abs(COALESCE(source_offset_sec, -1000) - $3) <= 5`,
      [tenantId, meetingId, sec, taskId],
    );
  }

  /**
   * Уже существующая задача по той же договорённости (ТЗ-25, §10): открытая, с тем же
   * названием и исполнителем, заведена за последний месяц — не из этого черновика.
   */
  duplicateTasks(tenantId: string, meetingId: string, draftIds: string[]) {
    if (!draftIds.length) return Promise.resolve([] as { draft_id: string; task_id: string; project_id: string; title: string }[]);
    return this.db.many<{ draft_id: string; task_id: string; project_id: string; title: string }>(
      `SELECT DISTINCT ON (d.id) d.id::text AS draft_id, t.id::text AS task_id, t.project_id::text AS project_id, t.title
         FROM meeting_task_drafts d
         JOIN tasks t ON t.tenant_id = d.tenant_id AND t.deleted_at IS NULL AND t.closed_at IS NULL
                     AND t.created_at > now() - interval '30 days'
                     AND lower(btrim(t.title)) = lower(btrim(d.title))
                     AND (d.assignee_id IS NULL OR t.assignee_id = d.assignee_id)
        WHERE d.tenant_id = $1 AND d.meeting_id = $2 AND d.id::text = ANY($3::text[])
        ORDER BY d.id, t.created_at DESC`,
      [tenantId, meetingId, draftIds],
    );
  }

  /** Дорожка участника созвона: по ним «Повторить» расшифровывает с именами говорящих. */
  async addTrack(t: {
    tenantId: string; meetingId: string; fileId: string; userId: string | null; speaker: string; offsetSec: number;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO meeting_tracks (tenant_id, meeting_id, file_id, user_id, speaker, offset_sec) VALUES ($1,$2,$3,$4,$5,$6)`,
      [t.tenantId, t.meetingId, t.fileId, t.userId, t.speaker.slice(0, 255), t.offsetSec.toFixed(2)],
    );
  }

  tracks(tenantId: string, meetingId: string) {
    return this.db.many<{ file_id: string; user_id: string | null; speaker: string; offset_sec: string }>(
      `SELECT file_id::text, user_id::text, speaker, offset_sec FROM meeting_tracks
        WHERE tenant_id = $1 AND meeting_id = $2 ORDER BY id`,
      [tenantId, meetingId],
    );
  }

  /** Комната созвона: экран итогов находит по ней встречу, пока номера у него ещё нет (ТЗ-22). */
  async setRoom(id: string, roomId: string): Promise<void> {
    await this.db.query(`UPDATE meetings SET room_id = $2 WHERE id = $1`, [id, roomId]);
  }

  /** ТЗ 10.11: ИИ разобрал только первые 15 минут — лимит пробного периода. */
  async markTrialCut(id: string): Promise<void> {
    await this.db.query(`UPDATE meetings SET trial_cut=true, updated_at=now() WHERE id=$1`, [id]);
  }

  async isTrialCut(meetingId: string): Promise<boolean> {
    const r = await this.db.one<{ trial_cut: boolean }>(`SELECT trial_cut FROM meetings WHERE id=$1`, [meetingId]);
    return !!r?.trial_cut;
  }

  /** Первая строка протокола — пометка о лимите (ТЗ 10.11); повторно не добавляется. */
  async prefixSummary(tenantId: string, meetingId: string, line: string): Promise<void> {
    await this.db.query(
      `UPDATE meeting_summaries SET summary = $3::text || chr(10) || chr(10) || summary
        WHERE tenant_id=$1 AND meeting_id=$2 AND position($3::text in summary) = 0`,
      [tenantId, meetingId, line],
    );
  }

  async setDuration(id: string, seconds: number): Promise<void> {
    await this.db.query(`UPDATE meetings SET duration_sec=$2, updated_at=now() WHERE id=$1`, [id, seconds]);
  }

  /** Стенограмма пишется целиком: повторная обработка заменяет прежнюю, а не дописывает. */
  async replaceSegments(
    tenantId: string, meetingId: string,
    replies: (Reply & { speakerUserId?: string | null })[],
  ): Promise<void> {
    await this.db.withTransaction(async (c) => {
      await c.query(`DELETE FROM meeting_segments WHERE meeting_id=$1`, [meetingId]);
      for (const [idx, r] of replies.entries()) {
        await c.query(
          `INSERT INTO meeting_segments (tenant_id, meeting_id, idx, start_sec, end_sec, speaker, speaker_user_id, text)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [tenantId, meetingId, idx, r.start.toFixed(2), r.end.toFixed(2), r.speaker, r.speakerUserId ?? null, r.text],
        );
      }
    });
  }

  segments(tenantId: string, meetingId: string) {
    return this.db.many<{ idx: number; start_sec: string; end_sec: string | null; speaker: string | null; text: string }>(
      `SELECT idx, start_sec, end_sec, speaker, text FROM meeting_segments
        WHERE tenant_id=$1 AND meeting_id=$2 ORDER BY idx`,
      [tenantId, meetingId],
    );
  }

  /**
   * «Кратко» отдельно от полного разбора (ТЗ-22): появляется на экране итогов раньше
   * решений и задач. Полный разбор потом допишет остальное, не трогая этот текст.
   */
  async saveSummaryText(tenantId: string, meetingId: string, summary: string): Promise<void> {
    await this.db.query(
      `INSERT INTO meeting_summaries (meeting_id, tenant_id, summary, decisions, risks)
       VALUES ($1, $2, $3, '[]'::jsonb, '[]'::jsonb)
       ON CONFLICT (meeting_id) DO UPDATE SET summary = EXCLUDED.summary`,
      [meetingId, tenantId, summary],
    );
  }

  async saveSummary(
    tenantId: string, meetingId: string, summary: string,
    decisions: SourcedLine[], risks: string[], questions: SourcedLine[] = [],
  ): Promise<void> {
    await this.db.withTransaction(async (client) => {
      // в сводке решения — строками, как раньше: их читают бриф, письмо клиенту, бот
      await client.query(
        `INSERT INTO meeting_summaries (meeting_id, tenant_id, summary, decisions, risks, questions)
         VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb)
         ON CONFLICT (meeting_id) DO UPDATE SET summary=EXCLUDED.summary, decisions=EXCLUDED.decisions,
                                                risks=EXCLUDED.risks, questions=EXCLUDED.questions`,
        [meetingId, tenantId, summary, JSON.stringify(decisions.map((d) => d.text)), JSON.stringify(risks), JSON.stringify(questions)],
      );
      /*
        Решения встречи — ещё и в общий журнал решений (ТЗ-12, этап 5), рядом с решениями
        из переписки. Повторный разбор встречи пересобирает её строки; снятое человеком
        решение при этом не возвращается — он уже сказал, что это не решение.
      */
      // #4902 п. 9: записанное человеком (created_by) не трогаем, а задачу и «выполнено» у
      // пересобранных строк переносим по тексту — иначе повторный разбор стирал бы отметки
      const kept = (await client.query(
        `DELETE FROM decisions WHERE tenant_id = $1 AND meeting_id = $2 AND revoked_at IS NULL AND created_by IS NULL
         RETURNING btrim(text) AS text, task_id, done_at, done_by`,
        [tenantId, meetingId],
      )).rows.filter((r) => r.task_id || r.done_at);
      // в журнал — с источником (ТЗ-22): секунда записи и кто произнёс
      await client.query(
        `INSERT INTO decisions (tenant_id, project_id, meeting_id, text, decided_at, source_sec, speaker, speaker_user_id)
         SELECT m.tenant_id, COALESCE(m.project_id, ${MEETING_CHAT_PROJECT}), m.id, btrim(t.text), COALESCE(m.happened_at, m.created_at),
                t.sec, NULLIF(t.speaker, ''), NULLIF(t.speaker_user_id, '')::bigint
           FROM meetings m
          CROSS JOIN unnest($3::text[], $4::numeric[], $5::text[], $6::text[]) AS t(text, sec, speaker, speaker_user_id)
          WHERE m.tenant_id = $1 AND m.id = $2 AND btrim(t.text) <> ''
            AND NOT EXISTS (SELECT 1 FROM decisions x
                             WHERE x.meeting_id = m.id AND x.revoked_at IS NOT NULL AND x.text = btrim(t.text))`,
        [tenantId, meetingId, decisions.map((d) => d.text), decisions.map((d) => d.sec),
          decisions.map((d) => d.speaker ?? ''), decisions.map((d) => d.speakerUserId ?? '')],
      );
      if (kept.length) {
        await client.query(
          `UPDATE decisions d SET task_id = k.task_id::bigint, done_at = k.done_at::timestamptz, done_by = k.done_by::bigint
             FROM unnest($3::text[], $4::text[], $5::text[], $6::text[]) AS k(text, task_id, done_at, done_by)
            WHERE d.tenant_id = $1 AND d.meeting_id = $2 AND d.revoked_at IS NULL AND d.created_by IS NULL AND btrim(d.text) = k.text`,
          [tenantId, meetingId, kept.map((k) => k.text), kept.map((k) => k.task_id), kept.map((k) => k.done_at ? new Date(k.done_at).toISOString() : null),
            kept.map((k) => k.done_by)],
        );
      }
    });
  }

  /**
   * Проект созвона, начатого из чата (#4659, этап 0): у такой встречи `project_id` часто
   * пуст, хотя чат — проектный или привязан к проекту (`linked_project_id`). Только когда
   * у встречи своего проекта нет: выбранный руками проект важнее чата.
   */
  async chatProjectOf(tenantId: string, meetingId: string): Promise<string | null> {
    const row = await this.db.one<{ project_id: string | null }>(
      `SELECT ${MEETING_CHAT_PROJECT}::text AS project_id
         FROM meetings m WHERE m.tenant_id = $1 AND m.id = $2 AND m.project_id IS NULL`,
      [tenantId, meetingId],
    );
    return row?.project_id ?? null;
  }

  summary(tenantId: string, meetingId: string) {
    return this.db.one<{ summary: string; decisions: string[]; risks: string[]; questions: SourcedLine[] }>(
      `SELECT summary, decisions, risks, questions FROM meeting_summaries WHERE tenant_id=$1 AND meeting_id=$2`,
      [tenantId, meetingId],
    );
  }

  /** Решения встречи из журнала — с источником и отметкой «изменили» (ТЗ-22, §10, §56). */
  meetingDecisions(tenantId: string, meetingId: string) {
    return this.db.many<{
      id: string; text: string; source_sec: string | null; speaker: string | null;
      superseded_by: string | null; revoked_at: Date | null;
    }>(
      `SELECT id::text, text, source_sec, speaker, superseded_by::text, revoked_at
         FROM decisions WHERE tenant_id = $1 AND meeting_id = $2 AND revoked_at IS NULL
        ORDER BY source_sec NULLS LAST, id`,
      [tenantId, meetingId],
    );
  }

  /**
   * #5394: одно уведомление организатору — «Создано N задач» со списком; у каждой задачи во
   * «Входящих» кнопка «Отменить». Повторный разбор той же встречи второго не создаёт.
   */
  async notifyTasksCreated(tenantId: string, userId: string, meetingId: string, title: string,
    tasks: { id: string; title: string; projectId: string | null; assigneeId: string | null }[]): Promise<string | null> {
    if (!tasks.length) return null;
    const names = await this.db.many<{ id: string; full_name: string }>(
      `SELECT id::text, full_name FROM users WHERE tenant_id=$1 AND id = ANY($2::bigint[])`,
      [tenantId, tasks.map((t) => t.assigneeId).filter(Boolean)]).catch(() => []);
    const list = tasks.map((t) => ({ ...t, assignee: names.find((n) => n.id === String(t.assigneeId))?.full_name ?? null }));
    const n = list.length;
    const word = n % 10 === 1 && n % 100 !== 11 ? 'задача' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'задачи' : 'задач';
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO notification_inbox (tenant_id, user_id, event_key, title, body, path, actor_id, task_id, details, dedup_key)
       VALUES ($1, $2, 'meeting.tasks_created', $3, $4, $5, NULL, NULL, $6::jsonb, $7)
       ON CONFLICT (user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING RETURNING id::text`,
      [tenantId, userId, `Создано ${n} ${word} со созвона «${title}»`.slice(0, 255),
        list.map((t) => `• ${t.title}${t.assignee ? ` — ${t.assignee}` : ''}`).join('\n').slice(0, 2000),
        `/meetings/${meetingId}`, JSON.stringify({ meetingId, tasks: list }), `meeting.tasks_created:${meetingId}`]);
    return row?.id ?? null;
  }

  /** Черновики пересоздаются при повторном разборе — но уже применённые не трогаем. */
  async replaceDrafts(tenantId: string, meetingId: string, drafts: {
    title: string; description: string | null; assigneeId: string | null; assigneeHint: string | null;
    projectId: string | null; projectHint: string | null;
    columnId: string | null; columnHint: string | null;
    authorId: string | null; authorHint: string | null;
    deadlineAt: string | null; quote: string | null;
    sourceSec?: number | null; sourceSpeaker?: string | null; confidence?: number | null; priority?: string | null;
  }[]): Promise<void> {
    await this.db.withTransaction(async (c) => {
      await c.query(`DELETE FROM meeting_task_drafts WHERE meeting_id=$1 AND status='pending'`, [meetingId]);
      for (const d of mergeDuplicateDrafts(drafts.map((x) => ({ ...x })))) {
        await c.query(
          `INSERT INTO meeting_task_drafts
             (tenant_id, meeting_id, title, description, assignee_id, assignee_hint,
              project_id, project_hint, column_id, column_hint, author_id, author_hint, deadline_at, quote,
              source_sec, source_speaker, confidence, priority)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [tenantId, meetingId, d.title, d.description, d.assigneeId, d.assigneeHint,
            d.projectId, d.projectHint, d.columnId, d.columnHint, d.authorId, d.authorHint, d.deadlineAt, d.quote,
            d.sourceSec ?? null, d.sourceSpeaker ?? null, d.confidence ?? null, d.priority ?? null],
        );
      }
    });
  }

  /** Проекты арендатора вместе с колонками — контекст для разбора встречи. */
  projectsWithColumns(tenantId: string) {
    return this.db.many<{
      id: string; name: string; columns: { id: string; name: string }[];
      description: string | null; aliases: string[] | null;
    }>(
      `SELECT p.id, p.name, p.description, p.aliases,
              COALESCE(json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.position)
                       FILTER (WHERE c.id IS NOT NULL), '[]') AS columns
         FROM projects p
    LEFT JOIN board_columns c ON c.project_id = p.id
        WHERE p.tenant_id = $1 AND p.status <> 'archived'
        GROUP BY p.id, p.name, p.description, p.aliases
        ORDER BY p.name`,
      [tenantId],
    );
  }

  /**
   * #5080 п. 2a: всё для протокола совещания одним заходом — участники (кто говорил и кто
   * приглашён), повестка события, поручения с исполнителем, сроком и секундой записи.
   */
  async protocolData(tenantId: string, meetingId: string) {
    const [people, agenda, items] = await Promise.all([
      this.db.many<{ name: string }>(
        `SELECT DISTINCT name FROM (
           SELECT coalesce(u.full_name, s.speaker) AS name FROM meeting_segments s LEFT JOIN users u ON u.id = s.speaker_user_id
            WHERE s.tenant_id = $1 AND s.meeting_id = $2
           UNION
           SELECT u.full_name FROM meetings m JOIN calendar_participants p ON p.event_id = m.event_id JOIN users u ON u.id = p.user_id
            WHERE m.tenant_id = $1 AND m.id = $2 AND p.status <> 'declined'
         ) x WHERE name IS NOT NULL AND name <> '' ORDER BY name`, [tenantId, meetingId]),
      this.db.one<{ body: string }>(
        `SELECT a.body FROM meetings m JOIN meeting_agendas a ON a.event_id = m.event_id AND a.tenant_id = m.tenant_id WHERE m.tenant_id = $1 AND m.id = $2`,
        [tenantId, meetingId]),
      this.db.many<{ title: string; assignee: string | null; deadline_at: Date | null; source_sec: number | null; task_id: string | null }>(
        `SELECT d.title, coalesce(u.full_name, d.assignee_hint) AS assignee, coalesce(t.deadline_at, d.deadline_at) AS deadline_at,
                d.source_sec, d.task_id::text
           FROM meeting_task_drafts d
           LEFT JOIN tasks t ON t.id = d.task_id AND t.deleted_at IS NULL
           LEFT JOIN users u ON u.id = coalesce(t.assignee_id, d.assignee_id)
          WHERE d.tenant_id = $1 AND d.meeting_id = $2 AND d.status <> 'rejected' ORDER BY coalesce(d.source_sec, 0), d.id`, [tenantId, meetingId]),
    ]);
    return { people: people.map((p) => p.name), agenda: agenda?.body ?? null, items };
  }

  drafts(tenantId: string, meetingId: string) {
    return this.db.many<DraftRow>(
      `SELECT * FROM meeting_task_drafts WHERE tenant_id=$1 AND meeting_id=$2 ORDER BY id`,
      [tenantId, meetingId],
    );
  }

  /**
   * Судьба созданных по встрече задач: жива ли, кто делает, где стоит.
   *
   * LEFT JOIN, а не INNER: задачу могли удалить, и Summary не должен вести человека
   * на несуществующую страницу — «задача удалена» честнее пустой ссылки.
   */
  linkedTasks(tenantId: string, meetingId: string) {
    return this.db.many<{
      draft_id: string; task_id: string; title: string | null; project_id: string | null;
      column_name: string | null; closed: boolean; assignee_name: string | null; manager_name: string | null;
      assignee_id: string | null; priority: string | null; deadline_at: Date | null; focus_date: string | null;
    }>(
      `SELECT d.id::text AS draft_id, d.task_id::text AS task_id,
              t.title, t.project_id::text AS project_id, c.name AS column_name,
              (t.closed_at IS NOT NULL) AS closed,
              ua.full_name AS assignee_name, um.full_name AS manager_name,
              -- «В мой Фокус» у срочного и на сегодня (ТЗ-22, §22)
              t.assignee_id::text AS assignee_id, t.priority, t.deadline_at, t.focus_date::text AS focus_date
         FROM meeting_task_drafts d
    LEFT JOIN tasks t ON t.id = d.task_id AND t.tenant_id = d.tenant_id
    LEFT JOIN board_columns c ON c.id = t.column_id
    LEFT JOIN users ua ON ua.id = t.assignee_id
    LEFT JOIN users um ON um.id = t.created_by
        WHERE d.tenant_id = $1 AND d.meeting_id = $2 AND d.task_id IS NOT NULL
        ORDER BY d.id`,
      [tenantId, meetingId],
    );
  }

  /**
   * Из какой встречи выросла задача — обратная ссылка в карточке.
   *
   * Через ту же таблицу черновиков: отдельного поля у задачи нет и не нужно, связь
   * уже есть, ей просто никто не пользовался.
   */
  meetingOfTask(tenantId: string, taskId: string) {
    return this.db.one<{ meeting_id: string; title: string | null; happened_at: Date | null; source_sec: string | null }>(
      `SELECT m.id::text AS meeting_id, m.title, m.happened_at, d.source_sec
         FROM meeting_task_drafts d
         JOIN meetings m ON m.id = d.meeting_id
        WHERE d.tenant_id = $1 AND d.task_id = $2
        ORDER BY d.id LIMIT 1`,
      [tenantId, taskId],
    );
  }

  draft(tenantId: string, id: string) {
    return this.db.one<DraftRow>(`SELECT * FROM meeting_task_drafts WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  }

  /**
   * Правка черновика ДО создания задачи.
   *
   * Пишем в базу, а не держим в форме: человек проверяет список после встречи не за
   * один присест — уходит уточнить, возвращается, обновляет страницу. Потерянные
   * правки здесь означают «проще создать задачу и переписать её потом», то есть ровно
   * ту работу, которую разбор встречи и должен был снять.
   *
   * Пустая строка — это осознанно стёртое описание, поэтому `undefined` (поле не
   * трогали) и `null`/'' (очистили) различаются.
   */
  async updateDraft(tenantId: string, id: string, patch: {
    title?: string; description?: string | null; assigneeId?: string | null; projectId?: string | null;
    deadlineAt?: string | null; priority?: string | null; tagIds?: string[];
  }): Promise<DraftRow | null> {
    return this.db.one<DraftRow>(
      `UPDATE meeting_task_drafts
          SET title = COALESCE($3, title),
              description = CASE WHEN $4::text IS NULL THEN description ELSE NULLIF($4::text, '') END,
              assignee_id = CASE WHEN $5::text IS NULL THEN assignee_id ELSE NULLIF($5::text, '')::bigint END,
              project_id = CASE WHEN $6::text IS NULL THEN project_id ELSE NULLIF($6::text, '')::bigint END,
              deadline_at = CASE WHEN $7::text IS NULL THEN deadline_at ELSE NULLIF($7::text, '')::timestamptz END,
              priority = CASE WHEN $8::text IS NULL THEN priority ELSE NULLIF($8::text, '') END,
              tag_ids = COALESCE($9::bigint[], tag_ids)
        WHERE tenant_id=$1 AND id=$2 AND status IN ('pending','failed')
        RETURNING *`,
      [
        tenantId, id,
        patch.title ?? null,
        patch.description === undefined ? null : String(patch.description ?? ''),
        patch.assigneeId === undefined ? null : String(patch.assigneeId ?? ''),
        patch.projectId === undefined ? null : String(patch.projectId ?? ''),
        patch.deadlineAt === undefined ? null : String(patch.deadlineAt ?? ''),
        patch.priority === undefined ? null : String(patch.priority ?? ''),
        patch.tagIds === undefined ? null : patch.tagIds,
      ],
    );
  }

  /**
   * Теги, подобранные ИИ (#4604). Только туда, где их ещё не подбирали: правку
   * человека повторный подбор не перетирает.
   */
  async setSuggestedTags(tenantId: string, id: string, tagIds: string[]): Promise<void> {
    await this.db.query(
      `UPDATE meeting_task_drafts SET tag_ids=$3::bigint[], ai_tag_ids=$3::bigint[]
        WHERE tenant_id=$1 AND id=$2 AND tag_ids IS NULL AND status IN ('pending','failed')`,
      [tenantId, id, tagIds],
    );
  }

  /**
   * Занять черновик под создание задачи: из двух одновременных «Создать» пройдёт
   * только один, второй получит false. Пока задача создаётся — статус 'applying'.
   */
  async claimDraft(id: string): Promise<boolean> {
    // упавший пункт пакета повторяется тем же путём; созданный — никогда (§17)
    const r = await this.db.query(
      `UPDATE meeting_task_drafts SET status='applying' WHERE id=$1 AND status IN ('pending','failed')`, [id],
    );
    return (r.rowCount ?? 0) > 0;
  }
  /** Задачу создать не вышло: черновик остаётся с причиной — его можно поправить и повторить. */
  async failDraft(id: string, message: string): Promise<void> {
    await this.db.query(
      `UPDATE meeting_task_drafts SET status='failed', error_message=$2 WHERE id=$1 AND status='applying'`,
      [id, message.slice(0, 500)],
    );
  }

  async markDraftApplied(id: string, taskId: string): Promise<void> {
    await this.db.query(`UPDATE meeting_task_drafts SET status='applied', task_id=$2, error_message=NULL WHERE id=$1`, [id, taskId]);
  }

  /** Что человек поправил в черновике руками — для качества разбора (§52). */
  async markEdited(id: string, fields: string[]): Promise<void> {
    if (!fields.length) return;
    await this.db.query(
      `UPDATE meeting_task_drafts
          SET edited_fields = ARRAY(SELECT DISTINCT unnest(edited_fields || $2::text[]))
        WHERE id = $1`,
      [id, fields],
    );
  }
  /** Вернуть отклонённый черновик в ожидание — путь назад для уборки. */
  async restoreDraft(id: string): Promise<void> {
    await this.db.query(`UPDATE meeting_task_drafts SET status='pending' WHERE id=$1 AND task_id IS NULL`, [id]);
  }

  async markDraftRejected(id: string): Promise<void> {
    await this.db.query(`UPDATE meeting_task_drafts SET status='rejected' WHERE id=$1`, [id]);
  }

  /** Сотрудники организации — для сопоставления имени, прозвучавшего на встрече. */
  teamMembers(tenantId: string) {
    return this.db.many<{ id: string; full_name: string; email: string | null }>(
      `SELECT id, full_name, email FROM users WHERE tenant_id=$1 AND is_active=TRUE`, [tenantId]);
  }

  // ---------- модератор встреч ----------

  /**
   * Из какого события календаря вырос созвон.
   *
   * Ищем по комнате: кнопка «Начать созвон» в событии ведёт именно в неё. Берём
   * ближайшее по времени событие с этой комнатой — комнату могут переиспользовать
   * из недели в неделю, и привязаться к прошлогодней планёрке было бы неверно.
   */
  eventByRoom(tenantId: string, roomId: string) {
    return this.db.one<{ id: string }>(
      `SELECT id FROM calendar_events
        WHERE tenant_id = $1 AND meet_room_id = $2
        ORDER BY abs(EXTRACT(EPOCH FROM (starts_at - now())))
        LIMIT 1`,
      [tenantId, roomId],
    );
  }

  /** Пояс организации: «в 15:00» на встрече — по её часам, а не по серверу. */
  async timezoneOf(tenantId: string): Promise<string> {
    const row = await this.db.one<{ timezone: string | null }>(`SELECT timezone FROM tenants WHERE id = $1`, [tenantId]);
    return row?.timezone || 'Europe/Moscow';
  }

  /**
   * #4749: у этого организатора на это время уже есть встреча — повторный разбор
   * («Разобрать заново») второй раз её не ставит.
   */
  async hasEventAt(tenantId: string, ownerId: string, startsAt: Date): Promise<boolean> {
    const row = await this.db.one<{ id: string }>(
      `SELECT id::text FROM calendar_events WHERE tenant_id = $1 AND owner_id = $2 AND starts_at = $3 LIMIT 1`,
      [tenantId, ownerId, startsAt],
    );
    return !!row;
  }

  async linkEvent(meetingId: string, eventId: string): Promise<void> {
    await this.db.query(`UPDATE meetings SET event_id=$2 WHERE id=$1`, [meetingId, eventId]);
  }

  /**
   * Кому рассылать итог: те, кто говорил на встрече, автор разбора и приглашённые
   * на событие. Молчавший участник — тоже участник, поэтому одних говоривших мало.
   */
  audience(tenantId: string, meetingId: string): Promise<{ user_id: string }[]> {
    return this.db.many<{ user_id: string }>(
      `SELECT DISTINCT u.id AS user_id
         FROM users u
        WHERE u.tenant_id = $1 AND u.is_active
          AND (
            u.id IN (SELECT s.speaker_user_id FROM meeting_segments s
                      WHERE s.meeting_id = $2 AND s.speaker_user_id IS NOT NULL)
            OR u.id = (SELECT m.created_by FROM meetings m WHERE m.id = $2)
            OR u.id IN (SELECT p.user_id FROM calendar_participants p
                         JOIN meetings m ON m.event_id = p.event_id
                        WHERE m.id = $2 AND p.status <> 'declined')
          )`,
      [tenantId, meetingId],
    );
  }

  /**
   * #5302: такая задача уже есть — открытая, за последние 30 дней, название похоже (триграммы).
   * Тогда черновик не создаёт новую, а связывается с ней.
   */
  async similarOpenTask(tenantId: string, title: string): Promise<{ id: string; title: string } | null> {
    if (String(title ?? '').trim().length < 8) return null;
    return this.db.one<{ id: string; title: string }>(
      `SELECT t.id::text, t.title FROM tasks t
        WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL
          AND t.created_at > now() - interval '30 days' AND similarity(lower(t.title), lower($2::text)) >= 0.55
        ORDER BY similarity(lower(t.title), lower($2::text)) DESC LIMIT 1`, [tenantId, title]);
  }

  /** Черновик встречи связан с уже существующей задачей (дубль не создаём). */
  async linkDraft(tenantId: string, draftId: string, taskId: string): Promise<void> {
    await this.db.query(`UPDATE meeting_task_drafts SET status = 'created', task_id = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'pending'`, [tenantId, draftId, taskId]);
  }

  /** Настройки компании, от которых зависит разбор: автосоздание и режим ассистента. */
  async meetingSettings(tenantId: string): Promise<{ autoTasks: boolean; mode: string }> {
    const row = await this.db.one<{ meeting_auto_tasks: boolean; assistant_mode: string }>(
      `SELECT meeting_auto_tasks, assistant_mode FROM tenants WHERE id = $1`, [tenantId],
    );
    return { autoTasks: row?.meeting_auto_tasks !== false, mode: row?.assistant_mode ?? 'copilot' };
  }

  async setAutoTasks(tenantId: string, enabled: boolean): Promise<boolean> {
    await this.db.query(`UPDATE tenants SET meeting_auto_tasks = $2 WHERE id = $1`, [tenantId, enabled]);
    return enabled;
  }
}
