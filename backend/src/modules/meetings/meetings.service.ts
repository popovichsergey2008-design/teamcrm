import { buildProtocolDocx } from '../../common/files/docx.util';
import { dropEcho } from './meeting-echo';
import { TRIAL_TEXT } from '../billing/trial-limits.service';
import { NpsStateService } from '../feedback/nps-state.service';
import { ProjectResolverService } from '../nl/project-resolver.service';
import { DbService } from '../../database/db.service';
import { TagsService } from '../tags/tags.service';
import { ProjectViewer } from '../../common/access/project-visibility';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { OrgService } from '../org/org.service';
import { orgLines } from '../org/org-rules';
import { Readable } from 'stream';
import { ModuleRef } from '@nestjs/core';
import { AppException } from '../../common/http/app-exception';
import { AiService } from '../ai/ai.service';
import { FilesService } from '../files/files.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { PromptsService } from '../prompts/prompts.service';
import { RealtimeService } from '../realtime/realtime.service';
import { TaskCardService } from '../taskcard/taskcard.service';
import { SecretaryService } from '../secretary/secretary.service';
import { TasksService } from '../tasks/tasks.service';
import { describeFfmpegError, extractAudioChunks, mixTracks } from './audio.util';
import { MEETING_ANALYZE_MAX_TOKENS, MEETING_PROMPT, SUMMARY_PROMPT, parseModelJson, validateMeetingAnalysis } from './meeting-schema';
import { defaultDeadline, draftConfidence, newsKind, otherOfTwo, speakerAt } from './postcall-rules';
import { DraftRow, MeetingsRepository } from './meetings.repository';
import { blocksOf, PostcallService } from './postcall.service';
import { AudioProofService } from './audio-proof.service';
import { TaskActivityRepository } from '../tasks/task-activity.repository';
import { parseSubtitles, repliesToText, Reply, shiftSegments } from './transcript.util';
import { trackBackground } from '../../common/background-work';
import { CalendarService } from '../calendar/calendar.service';
import { CalendarCardService } from '../calendar/calendar-card.service';
import { zonedToUtc } from '../tasks/recurrence';
import { MeetingPlan } from './meeting-schema';

import { runsBackground } from '../../common/process-role';
import { maskSecrets } from '../../common/secrets';
import { cleanSummary, guardProtocol, PRIVACY_PROMPT_RULE } from '../../common/personal-topics';
/** Записи встреч тяжелее обычных вложений: час видео легко весит сотни мегабайт. */
const MAX_RECORDING_BYTES = 600 * 1024 * 1024;
const SUBTITLE_EXT = /\.(vtt|srt)$/i;

async function toBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c));
  return Buffer.concat(chunks);
}

/**
 * Разбор записи встречи: файл → стенограмма → сводка и черновики задач.
 *
 * Задачи создаются ТОЛЬКО после подтверждения человеком и через обычный TasksService —
 * у ИИ нет отдельного входа в домен. Обработка идёт фоном: час записи — это минуты работы.
 */
/** Больше десяти задач с одной встречи — уже не разбор, а засорение доски. */
const MAX_AUTO_TASKS = 10;

/** Обработка, не сдвинувшаяся столько времени, — оборвалась (выкладка, падение процесса). */
const STUCK_AFTER_MIN = 120;

@Injectable()
export class MeetingsService implements OnModuleInit {
  private readonly log = new Logger('Meetings');

  /**
   * #4772: встреча висела «Расшифровываю…» с 23.10 — процесс перезапустили посреди
   * расшифровки, и продолжить её было некому. При старте подбираем такие встречи и
   * начинаем заново: дорожки и файлы лежат в хранилище. Через минуту после старта —
   * чтобы в сине-зелёной выкладке не перехватить работу у ещё живого прежнего цвета
   * (а порог в два часа его и так не заденет).
   */
  onModuleInit(): void {
    if (!runsBackground()) return; // фоновая работа — только в главном процессе (common/process-role)
    if (process.env.NODE_ENV === 'test') return;
    const t = setTimeout(() => { void this.resumeStuck(); }, 60_000);
    t.unref?.();
  }

  private async resumeStuck(): Promise<void> {
    const stuck = await this.repo.stuck(STUCK_AFTER_MIN).catch(() => []);
    for (const m of stuck) {
      this.log.warn(`встреча ${m.id} зависла в «${m.status}» — запускаю обработку заново`);
      await this.retry(m.tenant_id, m.id).catch((e) => this.log.warn(`встреча ${m.id}: ${(e as Error).message}`));
    }
  }

  /**
   * Кому рассказать о готовом разборе созвона.
   *
   * Подписчики регистрируются сами (см. службу заботы): встречам не нужно знать, кто
   * их слушает, — так модули остаются независимыми.
   */
  private readonly sinks: ((e: {
    tenantId: string; meetingId: string; roomId: string; summary: string | null;
  }) => Promise<void>)[] = [];

  onCallProcessed(fn: (e: {
    tenantId: string; meetingId: string; roomId: string; summary: string | null;
  }) => Promise<void>): void {
    this.sinks.push(fn);
  }

  /**
   * #4902, п. 10–11: итоги в чат, личные списки задач, автоповтор ошибки. Служба
   * итогов подписывается сама (MeetingRecapService) — встречам не нужно её знать,
   * а ей нужны applyDraft и reanalyze отсюда: прямой импорт дал бы кольцо.
   */
  private recap: RecapHooks | null = null;

  useRecap(hooks: RecapHooks): void {
    this.recap = hooks;
  }

  /** Обработка упала: автоповтор один раз, потом — карточка с «Повторить». Ошибка здесь ничего не роняет. */
  private async failed(tenantId: string, meetingId: string): Promise<void> {
    await this.recap?.onFailed(tenantId, meetingId).catch((e) => this.log.warn(`встреча ${meetingId}: ${(e as Error).message}`));
  }

  constructor(
    private readonly repo: MeetingsRepository,
    private readonly files: FilesService,
    private readonly ai: AiService,
    private readonly tasks: TasksService,
    private readonly knowledge: KnowledgeService,
    private readonly secretary: SecretaryService,
    private readonly realtime: RealtimeService,
    private readonly taskcard: TaskCardService,
    private readonly postcall: PostcallService,
    private readonly prompts: PromptsService,
    private readonly proofs: AudioProofService,
    private readonly activity: TaskActivityRepository,
    /** ТЗ-31: проект черновика, если у встречи его нет. */
    private readonly projectResolver: ProjectResolverService,
    private readonly tags: TagsService,
    /** #4779, п. 5: предложенные следующие встречи (meeting_next_events). */
    private readonly db: DbService,
    /** #5338: созвону выбрали проект — в Инфоцентр сразу (ленивый вызов библиотекаря). */
    private readonly moduleRef: ModuleRef,
    /** #4615, 23.10: структура компании — модели в разбор и подбор «руководителю дизайна». */
    @Optional() private readonly org?: OrgService,
    /** #4749: договорились о следующей встрече — ставим её в календарь. */
    @Optional() private readonly calendar?: CalendarService,
    /** #4787, п. 11: задачи из итогов — к карточке встречи. */
    @Optional() private readonly calendarCard?: CalendarCardService,
    @Optional() private readonly nps?: NpsStateService,
    @Optional() private readonly botTexts?: BotTextsService,
  ) {}

  list(tenantId: string, viewer: ProjectViewer) {
    return this.repo.list(tenantId, viewer);
  }

  /** Встреча видна человеку — иначе «не найдена», не выдаём, что она есть (ТЗ-21, этап 0). */
  async assertVisible(tenantId: string, id: string, viewer: ProjectViewer): Promise<void> {
    if (!(await this.repo.visible(tenantId, String(id), viewer))) throw AppException.notFound('Встреча не найдена');
  }

  async assertDraftVisible(tenantId: string, draftId: string, viewer: ProjectViewer): Promise<void> {
    const meetingId = await this.repo.meetingOfDraft(tenantId, String(draftId));
    if (!meetingId) throw AppException.notFound('Черновик не найден');
    await this.assertVisible(tenantId, meetingId, viewer);
  }

  async details(tenantId: string, id: string, viewer?: ProjectViewer) {
    if (viewer) await this.assertVisible(tenantId, id, viewer);
    const meeting = await this.repo.get(tenantId, id);
    if (!meeting) throw AppException.notFound('Встреча не найдена');
    const [segments, summary, drafts, tasks] = await Promise.all([
      this.repo.segments(tenantId, id),
      this.repo.summary(tenantId, id),
      this.repo.drafts(tenantId, id),
      // что из предложенного стало настоящими задачами — со ссылкой и текущим статусом
      this.repo.linkedTasks(tenantId, id),
    ]);
    // старые черновики (до #4604) получают теги при первом открытии — фоном
    if (drafts.some((d) => d.tag_ids == null && d.status === 'pending')) void this.suggestDraftTags(tenantId, id);
    return { meeting, segments, summary, drafts, tasks };
  }

  /**
   * #5080 п. 2a: протокол совещания в Word — в обычной форме: название, дата и время,
   * участники, повестка, решения, таблица поручений (№, поручение, исполнитель, срок, фрагмент).
   */
  async protocolDocx(tenantId: string, id: string, viewer: ProjectViewer & { userId: string }, tz = 'Europe/Moscow'): Promise<{ buffer: Buffer; fileName: string }> {
    const { meeting, summary } = await this.details(tenantId, id, viewer);
    const data = await this.repo.protocolData(tenantId, id);
    const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
    // title_ai — флаг «название придумал ИИ», а не текст
    const m = meeting as unknown as { title?: string | null; happened_at?: Date | null; created_at: Date; duration_sec?: number | null };
    const title = m.title || 'Совещание';
    const at = new Date(m.happened_at ?? m.created_at);
    const when = at.toLocaleString('ru-RU', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const dur = m.duration_sec ? `, ${Math.max(1, Math.round(Number(m.duration_sec) / 60))} мин` : '';
    const decisions = Array.isArray((summary as { decisions?: unknown } | null)?.decisions) ? ((summary as { decisions: string[] }).decisions) : [];
    const stamp = (sec: number | null) => (sec == null ? '' : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
    const buffer = await buildProtocolDocx({
      title, when: `${when}${dur}`, people: data.people,
      agenda: (data.agenda ?? '').split('\n').map((x) => x.replace(/^[-•*\d.)\s]+/, '').trim()).filter(Boolean),
      summary: (summary as { summary?: string } | null)?.summary ?? null,
      decisions,
      items: data.items.map((x, i) => ({
        n: i + 1, title: x.title, assignee: x.assignee ?? '—',
        due: x.deadline_at ? new Date(x.deadline_at).toLocaleString('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—',
        link: x.source_sec != null ? { text: stamp(Number(x.source_sec)), url: `${base}/meetings/${id}?t=${Math.floor(Number(x.source_sec))}` } : null,
        task: x.task_id ? `#${x.task_id}` : '',
      })),
    });
    const day = at.toISOString().slice(0, 10);
    return { buffer, fileName: `Протокол ${title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80)} ${day}.docx` };
  }

  /**
   * Итоги встречи после звонка (ТЗ-22): всё, что показывает экран, одним ответом —
   * разбор с готовностью блоков, сводка, решения, черновики, созданные задачи.
   * Открытие экрана владельцем отмечается: «итоги не разобраны» ≠ «итоги не видел».
   */
  async postcallView(tenantId: string, id: string, viewer: ProjectViewer & { userId: string }) {
    const details = await this.details(tenantId, id, viewer);
    const [review, decisions] = await Promise.all([
      this.postcall.review(tenantId, id),
      // решения — из журнала: с секундой, кто сказал, и можно отметить «изменили»
      this.repo.meetingDecisions(tenantId, id),
    ]);
    if (review && String(review.owner_id) === String(viewer.userId)) await this.postcall.opened(review);
    // письмо клиенту — только тому, кому его подготовили; отправляет он же
    const followup = await this.postcall.followupFor(tenantId, viewer.userId, id).catch(() => null);
    // ТЗ-25: фрагмент у каждого черновика, запись для предпросмотра (§34), уже существующие задачи (§10)
    const open = details.drafts.filter((d) => d.status === 'pending' || d.status === 'failed');
    const [proofs, duplicates] = await Promise.all([
      this.proofs.forDrafts(tenantId, id, open.map((d) => ({ ...d, id: String(d.id), source_sec: d.source_sec ?? null }))).catch(() => ({})),
      this.repo.duplicateTasks(tenantId, id, open.map((d) => String(d.id))).catch(() => []),
    ]);
    const recording = details.meeting.file_id && details.meeting.source !== 'transcript'
      ? this.files.signPlay(tenantId, String(details.meeting.file_id), 1800) : null;
    return {
      ...details,
      decisions,
      followup,
      // #4779, п. 5: следующая встреча — предложение ИИ, в календарь после подтверждения
      nextEvents: await this.nextEvents(tenantId, id).catch(() => []),
      proofs,
      recording,
      duplicates: Object.fromEntries(duplicates.map((x) => [x.draft_id, { taskId: x.task_id, projectId: x.project_id, title: x.title }])),
      review: review ? {
        status: review.status,
        ai: review.ai,
        blocks: blocksOf(review),
        ownerId: review.owner_id,
        canClose: this.postcall.canClose(review, viewer.userId),
        participants: review.participants,
        recapSentAt: review.recap_sent_at,
        // веха прозвучала в решениях — экран предложит пост в «Новости» (§26)
        newsWorthy: !!newsKind(decisions.map((d) => d.text)),
        snoozedUntil: review.snoozed_until,
        reviewedAt: review.reviewed_at,
        completedAt: review.completed_at,
      } : null,
    };
  }

  /** Предложенные ИИ следующие встречи (#4779, п. 5) — для экрана итогов. */
  async nextEvents(tenantId: string, meetingId: string) {
    const rows = await this.db.many<{
      id: string; title: string; starts_at: Date; ends_at: Date; organizer_id: string | null; participant_ids: string[];
      quote: string | null; status: string; event_id: string | null; names: string[] | null;
    }>(
      `SELECT n.id::text, n.title, n.starts_at, n.ends_at, n.organizer_id::text, n.participant_ids::text[] AS participant_ids,
              n.quote, n.status, n.event_id::text,
              (SELECT array_agg(u.full_name ORDER BY u.full_name) FROM users u
                WHERE u.tenant_id = n.tenant_id AND (u.id = ANY(n.participant_ids) OR u.id = n.organizer_id)) AS names
         FROM meeting_next_events n WHERE n.tenant_id=$1 AND n.meeting_id=$2 ORDER BY n.starts_at`, [tenantId, meetingId],
    );
    return rows.map((r: (typeof rows)[number]) => ({
      id: r.id, title: r.title, startsAt: r.starts_at, endsAt: r.ends_at, status: r.status, eventId: r.event_id,
      quote: r.quote, people: r.names ?? [],
    }));
  }

  /**
   * «Добавить в календарь» (#4779, п. 5): событие встаёт в календарь QEVO у участников и
   * уходит в их Google Календарь (хуки календаря); напоминание участникам за 10 минут.
   * Организатор — подтвердивший; остальные — участники предложения.
   */
  async acceptNextEvent(tenantId: string, meetingId: string, proposalId: string, userId: string) {
    if (!this.calendar) throw AppException.validation('Календарь недоступен');
    const p = await this.db.one<{ id: string; title: string; starts_at: Date; ends_at: Date; organizer_id: string | null; participant_ids: string[]; quote: string | null; status: string }>(
      `SELECT id::text, title, starts_at, ends_at, organizer_id::text, participant_ids::text[] AS participant_ids, quote, status
         FROM meeting_next_events WHERE tenant_id=$1 AND meeting_id=$2 AND id=$3`, [tenantId, meetingId, proposalId],
    );
    if (!p) throw AppException.notFound('Предложение не найдено');
    if (p.status !== 'pending') return this.nextEvents(tenantId, meetingId);
    if (new Date(p.starts_at).getTime() <= Date.now()) throw AppException.validation('Время встречи уже прошло — поставьте её в календаре вручную');
    const meeting = await this.db.one<{ title: string | null }>(`SELECT title FROM meetings WHERE tenant_id=$1 AND id=$2`, [tenantId, meetingId]);
    const people = [...new Set([...(p.organizer_id ? [p.organizer_id] : []), ...p.participant_ids].map(String))].filter((id) => id !== String(userId));
    const from = meeting?.title ? `Договорились на встрече «${meeting.title}».` : 'Договорились на встрече.';
    const ev = await this.calendar.create(tenantId, { userId, role: 'member' }, {
      title: p.title.slice(0, 255),
      description: [from, p.quote ? `«${p.quote}»` : ''].filter(Boolean).join('\n'),
      startsAt: new Date(p.starts_at).toISOString(),
      endsAt: new Date(p.ends_at).toISOString(),
      scope: 'personal',
      participantIds: people,
      reminders: [10, 5, 0], // #4779: за 10 минут участникам (и за 5, и в момент начала — #4766)
    }) as { id?: string | number } | null;
    await this.db.query(
      `UPDATE meeting_next_events SET status='accepted', event_id=$4, decided_by=$5, decided_at=now() WHERE tenant_id=$1 AND meeting_id=$2 AND id=$3`,
      [tenantId, meetingId, proposalId, ev?.id ?? null, userId],
    );
    void this.secretary.record({
      tenantId, userId, kind: 'meeting_summary',
      summary: `Встреча со встречи поставлена в календарь: «${p.title}»`, subjectType: 'meeting', subjectId: meetingId,
    });
    return this.nextEvents(tenantId, meetingId);
  }

  async dismissNextEvent(tenantId: string, meetingId: string, proposalId: string, userId: string) {
    await this.db.query(
      `UPDATE meeting_next_events SET status='dismissed', decided_by=$4, decided_at=now()
        WHERE tenant_id=$1 AND meeting_id=$2 AND id=$3 AND status='pending'`, [tenantId, meetingId, proposalId, userId],
    );
    return this.nextEvents(tenantId, meetingId);
  }

  /** «Подготовить пост в Новости» по вехе встречи. */
  async postcallNews(tenantId: string, id: string, viewer: ProjectViewer & { userId: string }) {
    await this.assertVisible(tenantId, id, viewer);
    const [meeting, decisions] = await Promise.all([this.repo.get(tenantId, id), this.repo.meetingDecisions(tenantId, id)]);
    if (!meeting) throw AppException.notFound('Встреча не найдена');
    return this.postcall.toNews(tenantId, id, viewer.userId, meeting, decisions.map((d) => d.text));
  }

  /**
   * Экран итогов открывается сразу после «Завершить», а встреча появляется чуть позже —
   * когда допишется запись. Экран спрашивает по комнате, пока не получит номер.
   */
  async postcallByRoom(tenantId: string, roomId: string, viewer: ProjectViewer) {
    const row = await this.postcall.meetingByRoom(tenantId, roomId);
    if (!row) return { meetingId: null };
    await this.assertVisible(tenantId, row.id, viewer);
    return { meetingId: row.id };
  }

  /** Встреча, из которой выросла задача: обратный переход из карточки в Summary. */
  meetingOfTask(tenantId: string, taskId: string) {
    return this.repo.meetingOfTask(tenantId, taskId);
  }

  /** Загрузка записи или готовых субтитров. Обработку запускаем фоном и сразу отвечаем. */
  async create(
    tenantId: string, actorId: string,
    input: { title: string; projectId?: string | null; happenedAt?: string | null; chatId?: string | null },
    file: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    const isSubtitles = SUBTITLE_EXT.test(file.originalname);
    const stored = await this.files.upload({
      tenantId, userId: actorId, buffer: file.buffer, fileName: file.originalname,
      // .vtt/.srt приходят как text/plain или octet-stream — нормализуем, чтобы пройти валидацию
      contentType: isSubtitles ? 'text/plain' : file.mimetype,
      ownerKind: 'meeting_recording', maxBytes: MAX_RECORDING_BYTES,
    });

    const meeting = await this.repo.create({
      tenantId, projectId: input.projectId ?? null, title: input.title.trim().slice(0, 255),
      happenedAt: input.happenedAt ?? null, source: isSubtitles ? 'transcript' : 'audio',
      fileId: stored.id, createdBy: actorId, chatId: input.chatId ?? null,
    });

    void this.process(tenantId, meeting.id);
    return meeting;
  }

  /**
   * Запись СВОЕГО созвона: дорожка на каждого участника, поэтому говорящий известен
   * достоверно — не по эвристике имени из субтитров, а по авторизованному пользователю.
   * Ради этого и городился огород с PlainTransport и ffmpeg.
   */
  async ingestCallRecording(input: {
    tenantId: string;
    actorId: string | null;
    projectId: string | null;
    title: string;
    /** Комната созвона: по ней встреча связывается с событием календаря. */
    roomId?: string | null;
    /** Чат, из которого начали созвон: туда придёт карточка с итогом. */
    chatId?: string | null;
    /** Задача, из которой звонили: итог ляжет и в её обсуждение. */
    taskId?: string | null;
    tracks: { userId: string; displayName: string; buffer: Buffer; fileName: string; offsetSec: number }[];
    /** Все, кто побывал на созвоне (ТЗ-22): итоги показывают и молчавших. */
    attendees?: { userId: string; name: string }[];
    /** Сколько шёл созвон — честнее, чем конец последней реплики. */
    durationSec?: number;
    /** ТЗ 10.11: запись остановлена лимитом пробного периода — ИИ разобрал первые 15 минут. */
    trialCut?: boolean;
  }): Promise<string | null> {
    if (!input.tracks.length) return null;

    const meeting = await this.repo.create({
      tenantId: input.tenantId, projectId: input.projectId, title: input.title.slice(0, 255),
      happenedAt: new Date().toISOString(), source: 'call', fileId: null, createdBy: input.actorId,
      chatId: input.chatId ?? null,
    });

    // Созвон шёл в комнате события — свяжем: итог уйдёт приглашённым, а следующая
    // повестка этой серии узнает, чем закончилась прошлая встреча.
    if (input.roomId) {
      await this.repo.setRoom(meeting.id, input.roomId).catch(() => undefined);
      const event = await this.repo.eventByRoom(input.tenantId, input.roomId).catch(() => null);
      if (event) await this.repo.linkEvent(meeting.id, event.id).catch(() => undefined);
    }
    if (input.durationSec) await this.repo.setDuration(meeting.id, input.durationSec).catch(() => undefined);
    if (input.trialCut) await this.repo.markTrialCut(meeting.id).catch(() => undefined);

    // Итоги встречи (ТЗ-22): разбор заводится сразу, экран после звонка уже ждёт его.
    // Без распознавания речи итогов не собрать — короткий экран: запись, участники, время.
    const ai = await this.ai.canTranscribe(input.tenantId).catch(() => false);
    const attendees = input.attendees?.length
      ? input.attendees
      : input.tracks.map((t) => ({ userId: t.userId, name: t.displayName }));
    await this.postcall.start({ tenantId: input.tenantId, meetingId: meeting.id, startedBy: input.actorId, ai, attendees });

    // trackBackground: выкладка не погасит процесс, пока разбор не закончен (21.10)
    void trackBackground((async () => {
      try {
        if (!ai) {
          await this.saveCallRecording(input, meeting.id);
          await this.repo.setStatus(meeting.id, 'recorded');
          await this.postcall.mark(input.tenantId, meeting.id, {
            transcript: 'skipped', summary: 'skipped', decisions: 'skipped', tasks: 'skipped', followup: 'skipped',
          });
          return;
        }
        await this.repo.setStatus(meeting.id, 'transcribing');
        await this.postcall.mark(input.tenantId, meeting.id, { transcript: 'running' });
        // запись сохраняется параллельно с расшифровкой: сведение ffmpeg не задерживает итоги
        const saved = this.saveCallRecording(input, meeting.id);
        const replies = await this.transcribeTracks(input.tenantId, input.tracks);
        await saved;
        if (!replies.length) {
          await this.repo.setStatus(meeting.id, 'error', SPEECH_EMPTY);
          await this.postcall.failRest(input.tenantId, meeting.id);
          // короткий звонок без речи служба итогов узнает сама и промолчит (#4902)
          await this.failed(input.tenantId, meeting.id);
          return;
        }

        await this.repo.replaceSegments(input.tenantId, meeting.id, replies);
        if (!input.durationSec) await this.repo.setDuration(meeting.id, Math.round(replies[replies.length - 1].end));
        await this.postcall.mark(input.tenantId, meeting.id, { transcript: 'ready' });

        await this.repo.setStatus(meeting.id, 'analyzing');
        await this.postcall.mark(input.tenantId, meeting.id, { summary: 'running', decisions: 'running', tasks: 'running' });
        await this.analyze(input.tenantId, meeting.id, input.projectId, replies);
        if (input.trialCut) await this.repo.prefixSummary(input.tenantId, meeting.id, TRIAL_TEXT.callCutProtocol).catch(() => undefined);
        // ТЗ 10.11: первый созвон с ИИ-протоколом — повод спросить оценку
        await this.nps?.protocol(input.tenantId, [input.actorId, ...attendees.map((a) => a.userId)]);
        await this.repo.setStatus(meeting.id, 'done');
        // письмо клиенту готовит навык секретаря (ТЗ-21) — подписчиком ниже, сразу после разбора
        await this.postcall.mark(input.tenantId, meeting.id, { summary: 'ready', decisions: 'ready', tasks: 'ready', followup: 'running' });
        this.knowledge.enqueue(input.tenantId, 'meeting', meeting.id);
        // Итог возвращается в тот разговор, из которого созвон начали: иначе половина
        // договорённостей не доходит до тех, кто в созвоне не был. #4902: название от ИИ,
        // карточка итогов с задачами по людям и личные списки задач — службой итогов.
        if (this.recap) {
          await this.recap.afterAnalysis(input.tenantId, meeting.id)
            .catch((e) => this.log.warn(`итоги созвона в чат не ушли: ${(e as Error).message}`));
        } else {
          await this.postCardToChat(input.tenantId, meeting.id, input.chatId ?? null)
            .catch((e) => this.log.warn(`карточка мита в чат не ушла: ${(e as Error).message}`));
        }
        // Созвон начали из задачи — итог возвращается в её обсуждение тем же путём,
        // что и в чат: разговор по задаче есть работа по ней, а не отдельное событие.
        await this.postCardToTask(input.tenantId, meeting.id, input.taskId ?? null, input.actorId)
          .catch((e) => this.log.warn(`итог созвона в задачу не ушёл: ${(e as Error).message}`));
        /*
          Разбор готов — рассказываем тем, кто его ждал.

          Подписка, а не прямой вызов: службе заботы нужен итог созвона, но встречи
          не должны знать о её существовании. Через прямой вызов вышло бы кольцо
          зависимостей (поддержка → агент → помощник → встречи → поддержка), а
          кольца в модулях всегда заканчиваются загадочными отказами при старте.
        */
        const summary = (await this.repo.summary(input.tenantId, meeting.id))?.summary ?? null;
        for (const sink of this.sinks) {
          await sink({ tenantId: input.tenantId, meetingId: meeting.id, roomId: input.roomId ?? '', summary })
            .catch((e) => this.log.warn(`подписчик разбора созвона: ${(e as Error).message}`));
        }
        // письма клиенту не случилось (клиента нет, навык выключен, сбой) — блок не ждёт вечно
        await this.postcall.settleFollowup(input.tenantId, meeting.id);
      } catch (e) {
        this.log.warn(`созвон ${meeting.id}: ${(e as Error).message}`);
        // сбой ИИ — понятным текстом и с «Разобрать заново», как у загруженных записей
        await this.repo.setStatus(meeting.id, 'error', meetingError(e)).catch(() => undefined);
        await this.postcall.failRest(input.tenantId, meeting.id).catch(() => undefined);
        await this.failed(input.tenantId, meeting.id);
      }
    })());

    return meeting.id;
  }

  /**
   * Сохранить запись созвона: дорожки по людям — на случай спора «я такого не говорил»,
   * и одну сведённую на всех (ТЗ-21) — для проигрывателя и перехода к секунде.
   *
   * Владелец файлов — сотрудник: files.uploaded_by ссылается на users(id), а дорожка
   * вполне может принадлежать гостю. Некому владеть — записи не храним, но стенограмму
   * всё равно делаем: она ценнее исходных файлов. Ошибки не роняют разбор.
   */
  private async saveCallRecording(
    input: {
      tenantId: string; actorId: string | null;
      tracks: { userId: string; displayName: string; buffer: Buffer; fileName: string; offsetSec: number }[];
    },
    meetingId: string,
  ): Promise<void> {
    const owner = input.actorId ?? input.tracks.find((t) => !t.userId.startsWith('guest:'))?.userId ?? null;
    if (!owner) {
      this.log.warn(`встреча ${meetingId}: дорожки не сохранены — в комнате не было сотрудника`);
      return;
    }
    for (const track of input.tracks) {
      await this.files.upload({
        tenantId: input.tenantId, userId: owner, buffer: track.buffer,
        fileName: track.fileName, contentType: 'audio/ogg',
        ownerKind: 'meeting_recording', ownerId: meetingId, maxBytes: MAX_RECORDING_BYTES,
      })
        // кто и с какой секунды — чтобы «Повторить» после сбоя дал стенограмму с именами
        .then((f) => this.repo.addTrack({
          tenantId: input.tenantId, meetingId, fileId: String(f.id),
          userId: track.userId.startsWith('guest:') ? null : track.userId,
          speaker: track.userId.startsWith('guest:') ? `${track.displayName} (гость)` : track.displayName,
          offsetSec: track.offsetSec,
        }))
        .catch((e) => this.log.warn(`дорожка ${track.userId} не сохранена: ${(e as Error).message}`));
    }
    await mixTracks(input.tracks)
      .then(async (mixed) => {
        if (!mixed) return;
        const f = await this.files.upload({
          tenantId: input.tenantId, userId: owner, buffer: mixed, fileName: `meeting-${meetingId}.mp3`, contentType: 'audio/mpeg',
          ownerKind: 'meeting_recording', ownerId: meetingId, maxBytes: MAX_RECORDING_BYTES,
        });
        await this.repo.setFile(meetingId, String(f.id));
      })
      .catch((e) => this.log.warn(`встреча ${meetingId}: запись не сведена — ${(e as Error).message}`));
  }

  /**
   * Дорожки созвона → одна стенограмма. Говорящий известен по дорожке, а не по
   * догадке модели. Расшифровка параллельная (ТЗ-22): итоги ждут самую длинную
   * дорожку, а не сумму всех; больше трёх разом — у Whisper свои пределы.
   */
  private async transcribeTracks(
    tenantId: string,
    tracks: { userId: string; displayName: string; buffer: Buffer; fileName: string; offsetSec: number }[],
  ): Promise<(Reply & { speakerUserId: string | null })[]> {
    const replies: (Reply & { speakerUserId: string | null })[] = [];
    // Словарь встречи нужен и здесь: записи созвонов идут этим путём,
    // а не тем, куда попадают загруженные вручную файлы.
    const hint = await this.speechHint(tenantId);
    await inPool(tracks, TRANSCRIBE_PARALLEL, async (track) => {
      const { chunks } = await extractAudioChunks(track.buffer, track.fileName);
      for (const chunk of chunks) {
        const segments = await retryOnNetwork(() => this.ai.transcribeSegments(
          tenantId, chunk.buffer, chunk.name, chunk.buffer.length / 4000, hint));
        // Гость сотрудником не является: speaker_user_id ссылается на users(id),
        // и запись туда «guest:<uuid>» уронила бы расшифровку всей встречи.
        const guest = track.userId.startsWith('guest:');
        for (const s of shiftSegments(segments, chunk.offsetSec + track.offsetSec)) {
          replies.push({
            ...s,
            speaker: guest && !track.displayName.endsWith('(гость)') ? `${track.displayName} (гость)` : track.displayName,
            speakerUserId: guest ? null : track.userId,
          });
        }
      }
    });
    // дорожки писались параллельно: сводим в одну ленту по времени, иначе диалог не читается
    replies.sort((a, b) => a.start - b.start);
    // #5075: чужой голос из колонок на соседней дорожке — повтор не того говорящего
    return tracks.length > 1 ? dropEcho(replies) : replies;
  }

  /** Повторная обработка — после сбоя или когда появился ключ распознавания. */
  /** #5338 п. 2: проект созвона; итоги — сразу в Инфоцентр этого проекта (если включён). */
  async setProject(tenantId: string, id: string, projectId: string | null, viewer: { userId: string; role: string }) {
    if (projectId) {
      const ok = await this.db.one<{ ok: boolean }>(
        `SELECT TRUE AS ok FROM projects p WHERE p.tenant_id = $1 AND p.id = $2 AND p.status <> 'archived'
            AND ($3 IN ('owner', 'admin') OR p.visibility = 'all'
                 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $4::bigint))`,
        [tenantId, projectId, viewer.role, viewer.userId]).catch(() => null);
      if (!ok) throw AppException.notFound('Проект не найден');
    }
    await this.db.query(`UPDATE meetings SET project_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, id, projectId]);
    if (projectId) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { HubLibrarianService } = require('../project-hub/hub-librarian.service');
        await this.moduleRef.get(HubLibrarianService, { strict: false }).meetingToHub(tenantId, id);
      } catch (e) { this.log.warn(`созвон ${id} → Инфоцентр: ${(e as Error).message}`); }
    }
    return { projectId };
  }

  async retry(tenantId: string, id: string) {
    const meeting = await this.repo.get(tenantId, id);
    if (!meeting) throw AppException.notFound('Встреча не найдена');
    await this.repo.setStatus(id, 'queued', null);
    await this.postcall.restart(tenantId, id);
    void this.process(tenantId, id);
    return { restarted: true };
  }

  /** Конвейер: стенограмма → разбор → черновики. Ошибки не роняют процесс, а видны в статусе. */
  process(tenantId: string, meetingId: string): Promise<void> {
    return trackBackground(this.processNow(tenantId, meetingId));
  }

  private async processNow(tenantId: string, meetingId: string): Promise<void> {
    try {
      const meeting = await this.repo.get(tenantId, meetingId);
      if (!meeting) return;
      /*
        #4772: у созвона источник — дорожки участников, а сведённый файл может так и не
        появиться (процесс оборвался, пока ffmpeg сводил). Раньше без файла повтор молча
        выходил, и встреча висела «Расшифровываю…» с 23.10. Нет ни файла, ни дорожек —
        это ошибка, а не вечное ожидание.
      */
      const callTracks = meeting.source === 'call' ? await this.repo.tracks(tenantId, meetingId) : [];
      if (!meeting.file_id && !callTracks.length) {
        await this.repo.setStatus(meetingId, 'error', 'Запись встречи не сохранилась — расшифровать нечего');
        await this.postcall.failRest(tenantId, meetingId);
        await this.failed(tenantId, meetingId);
        return;
      }

      await this.repo.setStatus(meetingId, 'transcribing');
      await this.postcall.mark(tenantId, meetingId, { transcript: 'running' });

      // Созвон с сохранёнными дорожками — по дорожкам, как в первый раз: с именами говорящих.
      const tracks = callTracks;
      let replies: (Reply & { speakerUserId?: string | null })[];
      if (tracks.length) {
        const loaded = [];
        for (const t of tracks) {
          const { stream } = await this.files.getForDownload(tenantId, t.file_id);
          loaded.push({
            userId: t.user_id ?? 'guest:', displayName: t.speaker, buffer: await toBuffer(stream),
            fileName: `track-${t.file_id}.ogg`, offsetSec: Number(t.offset_sec),
          });
        }
        replies = await this.transcribeTracks(tenantId, loaded);
      } else {
        const { stream } = await this.files.getForDownload(tenantId, String(meeting.file_id));
        const source = await toBuffer(stream);
        replies = meeting.source === 'transcript'
          ? parseSubtitles(source.toString('utf8'))
          : await this.transcribeRecording(tenantId, meetingId, source, meeting.title);
      }

      if (!replies.length) {
        await this.repo.setStatus(meetingId, 'error',
          meeting.source === 'transcript'
            ? 'В файле субтитров не нашлось реплик'
            : SPEECH_EMPTY);
        await this.postcall.failRest(tenantId, meetingId);
        await this.failed(tenantId, meetingId);
        return;
      }
      await this.repo.replaceSegments(tenantId, meetingId, replies);
      if (meeting.source === 'transcript') {
        await this.repo.setDuration(meetingId, Math.round(replies[replies.length - 1].end));
      }

      await this.runAnalysis(tenantId, meetingId, meeting.project_id, replies);
    } catch (e) {
      this.log.warn(`meeting ${meetingId} failed: ${(e as Error).message}`);
      await this.repo.setStatus(meetingId, 'error', meetingError(e)).catch(() => undefined);
      await this.postcall.failRest(tenantId, meetingId).catch(() => undefined);
      await this.failed(tenantId, meetingId);
    }
  }

  /** Разбор по готовой стенограмме и отметки «готово» — общий для первого прохода и повтора. */
  private async runAnalysis(tenantId: string, meetingId: string, projectId: string | null, replies: Reply[]): Promise<void> {
    await this.postcall.mark(tenantId, meetingId, { transcript: 'ready', summary: 'running', decisions: 'running', tasks: 'running' });
    await this.repo.setStatus(meetingId, 'analyzing');
    await this.analyze(tenantId, meetingId, projectId, replies);

    await this.repo.setStatus(meetingId, 'done');
    await this.postcall.mark(tenantId, meetingId, { summary: 'ready', decisions: 'ready', tasks: 'ready', followup: 'skipped' });
    this.knowledge.enqueue(tenantId, 'meeting', meetingId); // стенограмма → корпоративная память
    // #4902: и после повтора, и для загруженной записи из чата — итоги в чат и личные списки
    // (повторный разбор дублей не шлёт: карточка каждого вида одна на встречу)
    await this.recap?.afterAnalysis(tenantId, meetingId)
      .catch((e) => this.log.warn(`итоги встречи ${meetingId} в чат: ${(e as Error).message}`));
  }

  /**
   * «Разобрать заново» (13.10): итоги и задачи — по уже готовой стенограмме, без
   * повторного распознавания записи (оно долгое и платное). Нужно, когда разбор не
   * удался (кончились деньги на API) или вышел пустым. Созданные задачи не трогаем —
   * пересобираются только неподтверждённые черновики. Стенограммы нет — полный повтор.
   */
  /**
   * Дополнить сводку (19.11.2026): участник надиктовал то, что ИИ пропустил. Модель встраивает
   * дополнение в сводку, ничего из неё не удаляя; без ИИ — дописываем отдельным абзацем.
   * Слова человека важнее догадок модели: противоречие решается в пользу дополнения.
   */
  async addToSummary(tenantId: string, id: string, userId: string, text: string) {
    const meeting = await this.repo.get(tenantId, id);
    if (!meeting) throw AppException.notFound('Встреча не найдена');
    const add = text.trim();
    if (add.length < 3) throw AppException.validation('Дополнение пустое — надиктуйте ещё раз');
    const current = (await this.repo.summary(tenantId, id))?.summary ?? '';
    const who = (await this.db.one<{ full_name: string }>(`SELECT full_name FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, userId]))?.full_name ?? 'участник';
    const appended = `${current ? `${current}

` : ''}Дополнение (${who}): ${add}`;
    let next = appended;
    if (current) {
      const r = await this.ai.generateWithModel(tenantId,
        'Ниже сводка рабочей встречи и дополнение, которое надиктовал её участник: ИИ пропустил это при разборе. '
        + 'Встрой дополнение в сводку: ничего из сводки не удаляй и не сокращай, факты из дополнения поставь в подходящие '
        + 'места или отдельным абзацем; если дополнение противоречит сводке — верно дополнение. Пиши тем же простым языком, '
        + 'без списков и вступлений. Верни только итоговый текст сводки.',
        `Сводка:
${current}

Дополнение (${who}):
${add}`, 'meeting_summary_addendum',
      ).catch(() => null);
      const merged = r && !r.degraded ? cleanSummary(String(r.text ?? '').trim()) : '';
      // модель потеряла часть сводки — надёжнее просто дописать
      if (merged && merged.length >= current.length * 0.8) next = merged;
    }
    await this.repo.saveSummaryText(tenantId, id, next.slice(0, 8000));
    return { summary: next.slice(0, 8000) };
  }

  async reanalyze(tenantId: string, id: string) {
    const meeting = await this.repo.get(tenantId, id);
    if (!meeting) throw AppException.notFound('Встреча не найдена');
    if (['queued', 'transcribing', 'analyzing'].includes(String(meeting.status))) {
      throw AppException.conflict('Встреча ещё обрабатывается — дождитесь окончания');
    }
    const segs = await this.repo.segments(tenantId, id);
    if (!segs.length) return this.retry(tenantId, id);
    const replies: Reply[] = segs.map((s) => ({
      start: Number(s.start_sec), end: Number(s.end_sec ?? s.start_sec), speaker: s.speaker, text: s.text,
    }));
    await this.repo.setStatus(id, 'analyzing', null);
    void trackBackground(this.runAnalysis(tenantId, id, meeting.project_id, replies).catch(async (e) => {
      this.log.warn(`meeting ${id} reanalyze failed: ${(e as Error).message}`);
      await this.repo.setStatus(id, 'error', meetingError(e)).catch(() => undefined);
      await this.postcall.failRest(tenantId, id).catch(() => undefined);
      await this.failed(tenantId, id);
    }));
    return { restarted: true, mode: 'analysis' as const };
  }

  /**
   * Словарь встречи для распознавания: имена команды и рабочие слова.
   *
   * Без него Whisper подставляет похожее по звучанию из общего языка — так
   * «на Юру» превращалось в «на евро», а «стенограмма» в «синаграмму».
   * Имена сотрудников он угадать не может в принципе, их надо назвать.
   */
  private async speechHint(tenantId: string): Promise<string> {
    const team = await this.repo.teamMembers(tenantId).catch(() => []);
    const names = team.map((u) => u.full_name).filter(Boolean).slice(0, 40).join(', ');
    return [
      'Рабочий созвон команды.',
      names ? `Участники: ${names}.` : '',
      'Термины: задача, стенограмма, дедлайн, созвон, доска, проект, спринт, тестирование, интеграция.',
    ].filter(Boolean).join(' ');
  }

  /** Звук → куски → распознавание каждого куска → сшивка по времени. */
  private async transcribeRecording(tenantId: string, meetingId: string, source: Buffer, name: string): Promise<Reply[]> {
    const { chunks, durationSec } = await extractAudioChunks(source, name);
    if (durationSec) await this.repo.setDuration(meetingId, durationSec);

    const hint = await this.speechHint(tenantId);
    const replies: Reply[] = [];
    for (const chunk of chunks) {
      const segments = await retryOnNetwork(() => this.ai.transcribeSegments(tenantId, chunk.buffer, chunk.name, chunk.buffer.length / 4000, hint));
      replies.push(...shiftSegments(segments, chunk.offsetSec));
    }
    return replies;
  }

  /** Стенограмма → LLM → строгая схема → черновики задач с сопоставленными исполнителями. */
  /**
   * Карточка итога в чат.
   *
   * Ошибка здесь не должна ничего ронять: разбор уже сделан и лежит в разделе встреч,
   * а карточка — способ донести его до людей, а не сам результат.
   */
  private async postCardToChat(tenantId: string, meetingId: string, chatId: string | null): Promise<void> {
    if (!chatId) return;
    const [meeting, summary, drafts] = await Promise.all([
      this.repo.get(tenantId, meetingId),
      this.repo.summary(tenantId, meetingId).catch(() => null),
      this.repo.drafts(tenantId, meetingId).catch(() => []),
    ]);
    if (!meeting) return;

    const mins = Math.max(1, Math.round(Number(meeting.duration_sec ?? 0) / 60));
    const lines = [`Созвон завершён · ${mins} мин`];
    const text = String((summary as { summary?: string } | null)?.summary ?? '').trim();
    if (text) lines.push(text.slice(0, 600));
    if (drafts.length) lines.push(`Предложено задач: ${drafts.length}`);

    const messageId = await this.repo.postMeetingCard(tenantId, String(chatId), meetingId, lines.join('\n'));
    if (!messageId) return;
    // Карточка обязана появиться у всех сразу, как обычное сообщение: чат, который
    // «оживает» только после перезагрузки, никто не считает живым.
    const to = await this.repo.chatAudience(tenantId, String(chatId));
    this.realtime.emitToUsers(tenantId, to, 'chat.message', {
      chatId: String(chatId),
      message: {
        id: messageId, chat_id: String(chatId), author_id: null, author_name: null,
        body: lines.join('\n'), file_id: null, file_name: null,
        created_at: new Date().toISOString(), edited_at: null, meeting_id: String(meetingId),
      },
    });
  }

  /**
   * Итог созвона — в обсуждение задачи.
   *
   * Пишем обычным сообщением от того, кто созвон начал: в переписке задачи не должно
   * быть сущностей, которые выглядят иначе и ведут себя иначе. Ссылка на разбор
   * приложена — за подробностями человек идёт в раздел встреч, а факт разговора,
   * длительность и краткий итог остаются в задаче навсегда.
   *
   * Ошибка здесь ничего не роняет: разбор уже сделан и лежит в митах.
   */
  private async postCardToTask(
    tenantId: string, meetingId: string, taskId: string | null, actorId: string | null,
  ): Promise<void> {
    if (!taskId || !actorId) return;
    const [meeting, summary, drafts] = await Promise.all([
      this.repo.get(tenantId, meetingId),
      this.repo.summary(tenantId, meetingId).catch(() => null),
      this.repo.drafts(tenantId, meetingId).catch(() => []),
    ]);
    if (!meeting) return;

    const mins = Math.max(1, Math.round(Number(meeting.duration_sec ?? 0) / 60));
    const lines = [`Созвон по задаче завершён · ${mins} мин`];
    const text = String((summary as { summary?: string } | null)?.summary ?? '').trim();
    if (text) lines.push(text.slice(0, 1500));
    if (drafts.length) lines.push(`Предложено задач по итогам: ${drafts.length}`);
    lines.push(`Расшифровка и разбор: ${this.base()}/chat/meetings#m${meetingId}`);

    await this.taskcard.addComment(tenantId, String(taskId), String(actorId), lines.join('\n'), false);
  }

  private base(): string {
    return (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
  }

  /**
   * #5304: что видит модель при разборе встречи — стенограмма с датой, состав команды и доски.
   * Общее для разбора и песочницы обучения (POST /api/pc/agent/sandbox/meeting).
   */
  private async analysisInput(tenantId: string, meetingId: string | null, replies: Reply[]) {
    const [team, projects] = await Promise.all([
      this.repo.teamMembers(tenantId),
      this.repo.projectsWithColumns(tenantId).catch(() => []),
    ]);
    // Состав команды и доски идут вместе со стенограммой: без них модель не свяжет
    // «поставь на Юру» с Юрием Про и «в колонку Тексты» — с настоящей колонкой.
    // #4615, 23.10: должности и иерархия — «поставь руководителю дизайна» модель свяжет с человеком
    const org = this.org ? await this.org.snapshot(tenantId).catch(() => null) : null;
    const structure = org ? orgLines(org) : '';
    const roster = (team.length
      ? `Сотрудники компании: ${team.map((u) => u.full_name).slice(0, 60).join(', ')}.\n`
      : '') + (structure ? `${structure}\n` : '');
    // О чём проект и его другие названия (19.10): на встрече говорят «по CRM», «в мобилке»,
    // а не имя доски — без описания модель не свяжет это с проектом.
    const about = (p: { description: string | null; aliases: string[] | null }) => {
      const parts = [
        p.aliases?.length ? `другие названия: ${p.aliases.join(', ')}` : '',
        p.description?.trim() ? `о чём: ${p.description.trim().replace(/\s+/g, ' ').slice(0, 300)}` : '',
      ].filter(Boolean);
      return parts.length ? ` (${parts.join('; ')})` : '';
    };
    const boards = projects.length
      ? `Проекты и их колонки:\n${projects.slice(0, 40)
        .map((p) => `- ${p.name}${about(p)}: ${(p.columns ?? []).map((c) => c.name).join(', ') || '—'}`).join('\n')}\n`
      : '';
    // Без даты встречи модель не переведёт «до пятницы» в срок — и срок терялся.
    const meeting = meetingId ? await this.repo.get(tenantId, meetingId) : null;
    const when = new Date(meeting?.happened_at ?? Date.now())
      .toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' });
    // #4902, п. 13: пароль, произнесённый или вставленный в созвон, модель не должна даже видеть
    const text = maskSecrets(repliesToText(replies)).slice(0, 120_000); // защита от гигантских встреч
    const transcript = `Дата встречи: ${when}.\n${roster}${boards}\n${text}`;
    return { team, projects, meeting, text, transcript, org };
  }

  /** #5304: промпт разбора — из PromptOps (ключ meeting.commitments); нет версии — текст из кода. */
  private async commitmentsPrompt(tenantId: string, override?: string | null) {
    if (override) return { body: override, versionId: null as string | null, model: undefined as string | undefined, params: undefined as Record<string, unknown> | undefined };
    const pr = await this.prompts.resolve(tenantId, 'meeting.commitments', {}).catch(() => null);
    return { body: pr?.body ?? MEETING_PROMPT, versionId: pr?.versionId ?? null, model: pr?.model ?? undefined, params: pr?.params ?? undefined };
  }

  /**
   * #5304: песочница — разбор готовой стенограммы без записи чего-либо: ни итогов, ни черновиков,
   * ни задач. Ответ: что нашла модель (задачи с исполнителем, сроком и цитатой, решения, вопросы)
   * и замечания проверки кода. overrideBody — проверить текст промпта без версии.
   */
  async sandboxAnalyze(tenantId: string, src: { meetingId?: string | null; transcript?: string | null }, overrideBody?: string | null) {
    let replies: Reply[];
    if (src.meetingId) {
      const m = await this.repo.get(tenantId, String(src.meetingId));
      if (!m) throw AppException.notFound('Встреча не найдена в пространстве песочницы');
      replies = (await this.repo.segments(tenantId, String(src.meetingId))).map((x) => ({
        start: Number(x.start_sec), end: Number(x.end_sec ?? x.start_sec), speaker: x.speaker, text: x.text,
      }));
      if (!replies.length) throw AppException.validation('У встречи нет стенограммы');
    } else {
      const raw = String(src.transcript ?? '').trim();
      if (raw.length < 20) throw AppException.validation('Нужен meetingId или transcript (текст стенограммы)');
      // «Имя: реплика» построчно; без имени — один говорящий
      replies = raw.split(/\r?\n/).filter((l) => l.trim()).slice(0, 4000).map((l, i) => {
        const m = /^\s*(?:\[?(\d{1,2}:\d{2})\]?\s*)?([^:]{1,40}):\s+(.+)$/.exec(l);
        return { start: i * 5, end: i * 5 + 5, speaker: m ? m[2].trim() : 'Участник', text: (m ? m[3] : l).trim() };
      });
    }
    const input = await this.analysisInput(tenantId, src.meetingId ? String(src.meetingId) : null, replies);
    const prompt = await this.commitmentsPrompt(tenantId, overrideBody);
    const t0 = Date.now();
    const answer = await this.ai.generateWithModel(tenantId, `${prompt.body}
${PRIVACY_PROMPT_RULE}`, input.transcript, 'meeting_analyze_sandbox', {
      maxTokens: MEETING_ANALYZE_MAX_TOKENS, promptVersionId: prompt.versionId, model: prompt.model, params: prompt.params,
    });
    if (answer.degraded) throw new AiUnavailableError();
    const parsed = parseModelJson(answer.text);
    const { value, errors } = validateMeetingAnalysis(parsed, { tz: await this.repo.timezoneOf(tenantId).catch(() => 'Europe/Moscow') });
    /*
      #5394: исполнитель — тем же правилом, что в настоящем разборе: названный по имени, иначе в
      созвоне вдвоём — второй участник (#5302). Раньше песочница показывала сырой ответ модели, и
      задача без имени выглядела «без исполнителя», хотя после созвона исполнитель у неё был бы.
    */
    const team = input.team;
    const speakerIds = replies.map((r) => matchTeamMember(team, r.speaker ?? ''));
    const nameOf = (id: string | null) => (id ? team.find((u) => String(u.id) === String(id))?.full_name ?? null : null);
    const tasks = (value?.tasks ?? []).map((t) => {
      const at = speakerAt(replies, t.sec, t.quote);
      const authorId = matchTeamMember(team, t.authorHint) ?? at.speakerUserId ?? matchTeamMember(team, at.speaker ?? '');
      const named = matchTeamMember(team, t.assigneeHint);
      const assigneeId = named ?? otherOfTwo(speakerIds, authorId);
      return { ...t, assigneeId, assignee: nameOf(assigneeId), assigneeBy: named ? 'name' : assigneeId ? 'two_person' : null };
    });
    return {
      ms: Date.now() - t0, promptVersionId: prompt.versionId, override: !!overrideBody,
      ok: !!value && !errors.length, checks: errors, raw: String(answer.text ?? '').slice(0, 20_000),
      tasks, decisions: value?.decisions ?? [], questions: value?.questions ?? [], summary: value?.summary ?? null,
    };
  }

  private async analyze(tenantId: string, meetingId: string, projectId: string | null, replies: Reply[]): Promise<void> {
    // #4659, этап 0: созвон из проектного чата без своего проекта — проект берём у чата,
    // иначе задачи встречи ждут выбора проекта, а решения не попадают в Хронику проекта
    if (!projectId) projectId = await this.repo.chatProjectOf(tenantId, meetingId).catch(() => null);
    const { team, projects, meeting, text, transcript, org } = await this.analysisInput(tenantId, meetingId, replies);

    /*
      Итоги встречи (ТЗ-22): «Кратко» — отдельным коротким вызовом, параллельно с полным
      разбором. Первый полезный блок появляется на экране за секунды, а не после того,
      как модель разберёт задачи и решения целиком.
    */
    const quick = this.prompts.resolve(tenantId, 'meeting.summary_quick', {}).catch(() => null)
      .then((prompt) => this.ai.generateWithModel(tenantId, `${prompt?.body ?? SUMMARY_PROMPT}
${PRIVACY_PROMPT_RULE}`, text.slice(0, 60_000), 'meeting_summary_quick', {
        promptVersionId: prompt?.versionId ?? null, model: prompt?.model, params: prompt?.params,
      }))
      .then(async (r) => {
        // ИИ не ответил — заглушку за итоги не выдаём
        if (r.degraded) return null;
        const summary = cleanSummary(String(r.text ?? '').trim()).slice(0, 6000);
        if (!summary) return null;
        await this.repo.saveSummaryText(tenantId, meetingId, summary);
        await this.postcall.mark(tenantId, meetingId, { summary: 'ready' });
        return summary;
      })
      .catch((e) => { this.log.warn(`встреча ${meetingId}: краткие итоги — ${(e as Error).message}`); return null; });

    const prompt = await this.commitmentsPrompt(tenantId);
    const answer = await this.ai.generateWithModel(tenantId, `${prompt.body}
${PRIVACY_PROMPT_RULE}`, transcript, 'meeting_analyze', {
      maxTokens: MEETING_ANALYZE_MAX_TOKENS, promptVersionId: prompt.versionId, model: prompt.model, params: prompt.params,
    });
    /*
      Ключ есть, а ИИ не ответил (13.10: кончились деньги на API) — это сбой, а не
      «встреча без задач». Раньше заглушка сохранялась как итог, статус был «готово»,
      и повторить разбор было нечем. Теперь — ошибка с понятной причиной и кнопкой.
    */
    if (answer.degraded) { await quick; throw new AiUnavailableError(); }
    const raw = answer.text;
    const parsed = parseModelJson(raw);
    const { value, errors } = validateMeetingAnalysis(parsed, { tz: await this.repo.timezoneOf(tenantId).catch(() => 'Europe/Moscow') });
    if (errors.length) this.log.warn(`meeting ${meetingId}: разбор с замечаниями — ${errors.join('; ')}`);
    const quickSummary = await quick;
    if (!value) {
      await this.repo.saveSummary(tenantId, meetingId, quickSummary ?? 'ИИ не смог разобрать встречу. Стенограмма доступна целиком.', [], [], []);
      return;
    }
    // #4902, п. 13: модель могла ослушаться — секреты маской, личное в риски только нейтрально
    guardProtocol(value);

    // Кто произнёс решение или вопрос — по реплике в этой секунде, а не со слов модели:
    // говорящий у своих созвонов известен достоверно, по дорожке участника.
    const sourced = (list: { text: string; sec: number | null }[]) => list.map((d) => ({ ...d, ...speakerAt(replies, d.sec) }));
    await this.repo.saveSummary(
      tenantId, meetingId, quickSummary ?? value.summary, sourced(value.decisions), value.risks, sourced(value.questions),
    );
    // Протокол встречи — самая дорогая ручная работа из всего, что делает ассистент:
    // раньше его писал человек по памяти, если вообще писал.
    void this.secretary.record({
      tenantId, kind: 'meeting_summary',
      summary: `Протокол встречи: ${value.decisions.length} договорённостей, ${value.tasks.length} задач`,
      subjectType: 'meeting', subjectId: meetingId,
    });

    /*
      ТЗ-31, §26: у встречи нет проекта и вслух его не назвали — определитель по каждой
      задаче (участники, клиент, недавнее) от имени того, кто загрузил запись. Только
      уверенный (HIGH): иначе черновик ждёт выбора — «4 готовы, 1 требует проекта».
    */
    /*
      Повторный разбор («Разобрать заново»): задачи, уже созданные или отклонённые по
      этой встрече, второй раз не предлагаем — иначе автосоздание завело бы дубли.
    */
    const norm = (t: string) => t.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();
    const decided = new Set((await this.repo.drafts(tenantId, meetingId).catch(() => []))
      .filter((d) => d.status !== 'pending').map((d) => norm(String(d.title ?? ''))));
    if (decided.size) value.tasks = value.tasks.filter((t) => !decided.has(norm(t.title)));

    /*
      #4604: определитель — и когда у встречи есть свой проект. Встреча в чате QEVO
      обсуждает и чужие проекты: уверенное совпадение по смыслу задачи (описание,
      ключевые слова проекта) важнее проекта встречи, названный вслух — важнее всего.
    */
    const resolvedFor = new Map<number, string>();
    if (meeting?.created_by) {
      await Promise.all(value.tasks.map(async (t, i) => {
        if (matchNamed(projects, t.projectHint)) return;
        const r = await this.projectResolver.resolveAs(tenantId, String(meeting.created_by), {
          text: [t.title, t.projectHint, t.quote].filter(Boolean).join(' '),
          peopleIds: [matchTeamMember(team, t.assigneeHint), matchTeamMember(team, t.authorHint)],
        }).catch(() => null);
        if (r?.level === 'HIGH' && r.projectId) resolvedFor.set(i, r.projectId);
      }));
    }

    /*
      #4615, 23.10: исполнителя не назвали по имени — то же правило, что везде: роль
      («руководителю дизайна»), иначе руководитель отдела направления. Подбор «по загрузке»
      здесь не берём: задачи со встречи с исполнителем создаются сами.
    */
    const finalProject = (t: (typeof value.tasks)[number], i: number) => matchNamed(projects, t.projectHint)?.id ?? resolvedFor.get(i) ?? projectId ?? null;
    const seers = org && this.org
      ? await this.org.seers(tenantId, value.tasks.map((t, i) => finalProject(t, i)).filter((x): x is string => !!x).map(String)).catch(() => new Map<string, Set<string>>())
      : new Map<string, Set<string>>();
    const byStructure = (t: (typeof value.tasks)[number], i: number): string | null => {
      if (!org || !this.org) return null;
      const pid = finalProject(t, i);
      const see = pid ? seers.get(String(pid)) ?? new Set<string>() : null;
      const c = this.org.decide(org, (u) => !see || see.has(String(u)), {
        authorId: matchTeamMember(team, t.authorHint) ?? (meeting?.created_by ? String(meeting.created_by) : null),
        text: [t.assigneeHint, t.title, t.description, t.quote].filter(Boolean).join('\n'),
      });
      if (!c.userId || !['role', 'lead', 'deputy'].includes(c.source)) return null;
      const got = org.people.find((p) => p.id === c.userId);
      if (got) got.openTasks += 1;
      return c.userId;
    };

    // #5302: кто говорил на встрече (по дорожке или по имени из стенограммы) — для «созвона вдвоём»
    const speakerIds = replies.map((r) => (r as Reply & { speakerUserId?: string | null }).speakerUserId ?? matchTeamMember(team, r.speaker ?? ''));
    const tzDefault = await this.repo.timezoneOf(tenantId).catch(() => 'Europe/Moscow');
    const meetingAt = new Date(meeting?.happened_at ?? Date.now());
    // #5309, п. 5: срок по умолчанию — настройка обучения агента
    const dueTime = this.botTexts ? await this.botTexts.setting('meeting.default_due_time', tenantId, '18:00') : '18:00';
    await this.repo.replaceDrafts(tenantId, meetingId, value.tasks.map((t, i) => {
      // Названный вслух проект важнее выбранного при загрузке записи: на встрече
      // говорят о деле, а поле в форме часто оставляют пустым.
      const project = matchNamed(projects, t.projectHint);
      const column = project ? matchNamed(project.columns ?? [], t.columnHint) : null;
      const at = speakerAt(replies, t.sec, t.quote);
      const authorId = matchTeamMember(team, t.authorHint) ?? at.speakerUserId ?? matchTeamMember(team, at.speaker ?? '');
      // #5302: исполнитель не назван — по должностям; в созвоне вдвоём — второй участник
      const assigneeId = matchTeamMember(team, t.assigneeHint) ?? byStructure(t, i) ?? otherOfTwo(speakerIds, authorId);
      return {
        title: t.title,
        description: t.description,
        assigneeId,
        assigneeHint: t.assigneeHint,
        projectId: project?.id ?? resolvedFor.get(i) ?? projectId ?? null,
        projectHint: t.projectHint,
        columnId: column?.id ?? null,
        columnHint: t.columnHint,
        // Постановщик — тот, кто поручил на встрече, а не тот, кто нажмёт «создать».
        authorId,
        authorHint: t.authorHint,
        // #5302: срок не назвали — завтра в 18:00 (поменять можно в черновике и в задаче)
        deadlineAt: t.deadline ?? defaultDeadline(meetingAt, tzDefault, zonedToUtc, dueTime).toISOString(),
        quote: t.quote,
        sourceSec: at.sec,
        sourceSpeaker: at.speaker,
        confidence: draftConfidence(!!assigneeId, t.confidence),
        priority: t.urgent ? 'urgent' : null,
      };
    }));

    // теги — до автосоздания: задачи, созданные сразу, должны родиться с ними
    await this.suggestDraftTags(tenantId, meetingId);
    await this.afterMeeting(tenantId, meetingId, quickSummary ?? value.summary, value.decisions.length);
    if (value.meetings.length) await this.scheduleAgreed(tenantId, meetingId, value.meetings, team, replies, meeting);
  }

  /**
   * #4749 → #4779, п. 5: на встрече договорились о следующей — ИИ ПРЕДЛАГАЕТ событие с
   * датой и участниками на экране итогов; в календарь QEVO и Google оно попадает после
   * подтверждения (acceptNextEvent). Без дня и времени не предлагаем: угадывать время
   * нельзя. Кого назвали поимённо — их, иначе всех, кто был на встрече. Организатор — кто
   * предложил, иначе тот, кто загрузил запись. Время прошло или у организатора занято —
   * не предлагаем: встреча есть в итогах словами.
   */
  private async scheduleAgreed(
    tenantId: string, meetingId: string, plans: MeetingPlan[], team: { id: string; full_name: string }[],
    replies: Reply[], meeting: { title?: string | null; created_by?: string | null; happened_at?: Date | string | null } | null,
  ): Promise<void> {
    if (!this.calendar) return;
    const tz = await this.repo.timezoneOf(tenantId).catch(() => 'Europe/Moscow');
    const audience = (await this.repo.audience(tenantId, meetingId).catch(() => [])).map((r) => String(r.user_id));
    for (const p of plans) {
      try {
        if (!p.time) continue;
        const [y, m, d] = p.date.split('-').map(Number);
        const start = zonedToUtc(y, m, d, p.time, p.tz ?? tz);
        if (Number.isNaN(start.getTime()) || start.getTime() <= Date.now()) continue;
        const named = [...new Set(p.participants.map((n) => matchTeamMember(team, n)).filter((x): x is string => !!x))];
        const people = named.length >= 2 ? named : [...new Set([...named, ...audience])];
        const proposer = speakerAt(replies, p.sec, p.quote).speakerUserId;
        const organizer = (proposer && people.includes(String(proposer)) ? String(proposer) : null)
          ?? (meeting?.created_by ? String(meeting.created_by) : null) ?? people[0] ?? null;
        // #5090: на тестовом созвоне был один человек — встреча всё равно должна встать ему в календарь
        if (!organizer) continue;
        if (await this.repo.hasEventAt(tenantId, organizer, start)) continue;
        const end = new Date(start.getTime() + (p.durationMinutes ?? 30) * 60_000);
        await this.db.query(
          `INSERT INTO meeting_next_events (tenant_id, meeting_id, title, starts_at, ends_at, organizer_id, participant_ids, quote)
           SELECT $1::bigint, $2::bigint, $3::varchar, $4::timestamptz, $5::timestamptz, $6::bigint, $7::bigint[], $8::text
            WHERE NOT EXISTS (SELECT 1 FROM meeting_next_events WHERE tenant_id=$1::bigint AND meeting_id=$2::bigint AND starts_at=$4::timestamptz)`,
          [tenantId, meetingId, p.title.slice(0, 255), start, end, organizer, people.filter((id) => id !== organizer), p.quote ?? null],
        );
      } catch (e) {
        this.log.log(`встреча ${meetingId}: «${p.title}» не поставил — ${(e as Error).message}`);
      }
    }
  }

  /**
   * Теги черновикам (#4604): ИИ выбирает из тегов компании — «Программная задача»,
   * «Контентная», «Дизайнерская» и т. п. Берём уверенные; если уверенных нет — один
   * самый вероятный: задача без типа хуже, чем с типом, который поправят в строке.
   * Модель недоступна — черновик остаётся без тегов, разбору встречи это не мешает.
   */
  async suggestDraftTags(tenantId: string, meetingId: string): Promise<void> {
    const drafts = (await this.repo.drafts(tenantId, meetingId).catch(() => []))
      .filter((d) => d.tag_ids == null && (d.status === 'pending' || d.status === 'failed'));
    if (!drafts.length) return;
    await inPool(drafts, TAG_PARALLEL, async (d) => {
      try {
        const r = await this.tags.suggest(tenantId, { title: d.title, description: d.description });
        if (r.offline || !r.aiTagging) return; // попробуем при следующем открытии
        const pick = r.suggestions.length
          ? r.suggestions
          : [...r.maybe].sort((a, b) => b.confidence - a.confidence).slice(0, 1);
        await this.repo.setSuggestedTags(tenantId, String(d.id), pick.map((t) => String(t.tagId)).slice(0, 4));
      } catch (e) {
        this.log.warn(`теги черновика ${d.id}: ${(e as Error).message}`);
      }
    });
  }

  /**
   * Что происходит ПОСЛЕ разбора: задачи и рассылка итога.
   *
   * Раньше разбор заканчивался строкой в базе, и о нём знал только тот, кто сам
   * открыл страницу встречи. Теперь итог доходит до всех, кто на встрече был.
   *
   * Задачи создаются сами ТОЛЬКО там, где модель уверенно назвала и исполнителя,
   * и проект. Остальное остаётся черновиком: «ИИ ничего не создаёт молча» — правило,
   * которое дорого нарушать целиком, а ошибается модель именно в исполнителях.
   * Выключается тумблером «создавать задачи со встречи сразу».
   */
  private async afterMeeting(tenantId: string, meetingId: string, summary: string, decisions: number): Promise<void> {
    try {
      const [settings, meeting] = await Promise.all([
        this.repo.meetingSettings(tenantId),
        this.repo.get(tenantId, meetingId),
      ]);
      if (settings.mode === 'off') return; // ассистент выключен — молчим и ничего не создаём

      const created: { title: string; assigneeId: string | null; taskId?: string; projectId?: string | null }[] = [];
      const maxAuto = this.botTexts ? await this.botTexts.setting('meeting.max_auto_tasks', tenantId, MAX_AUTO_TASKS) : MAX_AUTO_TASKS;
      if (settings.autoTasks) {
        const actor = meeting?.created_by ?? null;
        for (const d of await this.repo.drafts(tenantId, meetingId)) {
          if (d.status !== 'pending' || !d.assignee_id || !d.project_id) continue;
          if (created.length >= maxAuto) break; // на всякий случай: разбор мог насчитать десятки
          // #5302: такая задача уже есть — связываем с ней и пишем в её чат цитату со созвона
          const same = await this.repo.similarOpenTask(tenantId, d.title).catch(() => null);
          if (same) {
            await this.repo.linkDraft(tenantId, d.id, same.id);
            await this.taskcard.addComment(tenantId, same.id, String(actor ?? d.assignee_id),
              `Снова обсуждали на созвоне «${meeting?.title ?? 'Встреча'}»${d.quote ? `: «${String(d.quote).slice(0, 300)}»` : ''}. Новую задачу не создаю — это она.`, false).catch(() => undefined);
            continue;
          }
          try {
            // тем же путём, что и руками: постановщик — тот, кто поручил на встрече
            const task = await this.applyDraft(tenantId, String(actor ?? d.assignee_id), d.id, undefined, { auto: true }) as unknown as { id: string | number; project_id?: string | number | null };
            created.push({ title: d.title, assigneeId: d.assignee_id, taskId: String(task.id), projectId: task.project_id != null ? String(task.project_id) : null });
          } catch (e) {
            this.log.warn(`встреча ${meetingId}: черновик ${d.id} не применён — ${(e as Error).message}`);
          }
        }
      }

      // #5394: организатору — ОДНО уведомление «Создано N задач» со списком и кнопкой «Отменить» у каждой
      if (created.length && meeting?.created_by) {
        await this.repo.notifyTasksCreated(tenantId, String(meeting.created_by), String(meetingId), meeting.title ?? 'Встреча', created.filter((c) => c.taskId)
          .map((c) => ({ id: c.taskId!, title: c.title, projectId: c.projectId ?? null, assigneeId: c.assigneeId })))
          .then((id) => { if (id) this.realtime.emitToUsers(tenantId, [String(meeting.created_by)], 'inbox.item', { id, eventKey: 'meeting.tasks_created', title: `Создано задач со созвона: ${created.length}`, toast: true }); })
          .catch((e) => this.log.warn(`уведомление о задачах встречи ${meetingId}: ${(e as Error).message}`));
      }

      const pending = (await this.repo.drafts(tenantId, meetingId)).filter((d) => d.status === 'pending').length;
      for (const person of await this.repo.audience(tenantId, meetingId)) {
        const mine = created.filter((t) => String(t.assigneeId) === String(person.user_id)).map((t) => t.title);
        this.realtime.emitToUsers(tenantId, [String(person.user_id)], 'assistant.meeting-result', {
          meetingId: String(meetingId),
          title: meeting?.title ?? 'Встреча',
          summary: summary.slice(0, 400),
          decisions,
          created: created.length,
          pending,
          mine,
        });
      }
    } catch (e) {
      // итог — не причина ронять разбор: стенограмма и сводка уже сохранены
      this.log.warn(`итог встречи ${meetingId}: ${(e as Error).message}`);
    }
  }

  /** Подтверждение черновика: создаём обычную задачу тем же путём, что и руками. */
  async applyDraft(
    tenantId: string, actorId: string, draftId: string, patch?: DraftPatch,
    /** `auto` — создано без человека (тумблер «задачи со встречи сразу»): подтверждать некому. */
    opts: { deferCut?: boolean; auto?: boolean } = {},
  ) {
    const draft = await this.repo.draft(tenantId, draftId);
    if (!draft) throw AppException.notFound('Черновик не найден');
    if (draft.status !== 'pending' && draft.status !== 'failed') throw AppException.conflict('Черновик уже обработан');
    if (patch) await this.repo.markEdited(draftId, editedFields(draft, patch));

    const projectId = patch?.projectId ?? draft.project_id;

    // Колонка — только если она принадлежит выбранному проекту: проект могли
    // сменить руками, и колонка из другого проекта сломала бы доску.
    const columnId = draft.column_id && String(projectId) === String(draft.project_id)
      ? draft.column_id : undefined;

    if (!(await this.repo.claimDraft(draftId))) throw AppException.conflict('Черновик уже обработан');
    let task: Awaited<ReturnType<TasksService['create']>>;
    try {
      // без проекта задаче некуда лечь — черновик остаётся с причиной, а не молча «ждёт»
      if (!projectId) throw AppException.validation('Выберите проект для задачи');
      task = await this.tasks.create(tenantId, {
        projectId,
        columnId,
        title: (patch?.title ?? draft.title).slice(0, 255),
        description: patch?.description ?? draft.description ?? undefined,
        assigneeId: (patch?.assigneeId ?? draft.assignee_id) ?? undefined,
        // Постановщик — тот, кто поручил на встрече. Нажавший «создать» лишь
        // подтвердил чужое поручение, и приписывать его себе неправильно.
        managerId: draft.author_id ?? undefined,
        // срок, названный на встрече, раньше терялся здесь
        deadlineAt: patch?.deadlineAt !== undefined
          ? (patch.deadlineAt || undefined)
          : (draft.deadline_at ? new Date(draft.deadline_at).toISOString() : undefined),
        priority: (patch?.priority !== undefined ? patch.priority : draft.priority) || undefined,
      } as any, actorId, opts.auto ? {} : { aiConfirm: { userId: actorId, source: 'meeting' } });
    } catch (e) {
      await this.repo.failDraft(draftId, e instanceof AppException ? e.message : 'Не удалось создать задачу');
      throw e;
    }

    await this.repo.markDraftApplied(draftId, task.id);
    /*
      #4902, п. 11: исполнитель сам создал свою задачу (экран итогов или «✓ беру») —
      это и есть подтверждение; в списке встреч она идёт в «подтверждено N из M».
    */
    const finalAssignee = patch?.assigneeId !== undefined ? patch.assigneeId : draft.assignee_id;
    if (!opts.auto && finalAssignee && String(finalAssignee) === String(actorId)) {
      await this.db.query(
        `UPDATE meeting_task_drafts SET confirm_state = 'taken', confirmed_at = now(), confirmed_by = $2
          WHERE id = $1 AND confirm_state IS NULL`, [draftId, actorId],
      ).catch(() => undefined);
    }
    await this.applyDraftTags(tenantId, actorId, draft, String(task.id), String(projectId), patch?.tagIds)
      .catch((e) => this.log.warn(`черновик ${draftId}: теги — ${(e as Error).message}`));
    await this.afterDraftApplied(tenantId, actorId, draft, String(task.id), String(projectId), patch?.audio, opts.deferCut === true)
      .catch((e) => this.log.warn(`черновик ${draftId}: источник задачи — ${(e as Error).message}`));
    void this.secretary.record({
      tenantId, userId: draft.author_id ?? actorId, kind: 'meeting_task',
      summary: `Задача со встречи: «${task.title}»`, subjectType: 'task', subjectId: task.id,
    });
    return task;
  }

  /** Теги задачи из черновика: выбранные человеком или подобранные ИИ — только живые теги компании. */
  private async applyDraftTags(
    tenantId: string, actorId: string, draft: DraftRow, taskId: string, projectId: string, chosen?: string[],
  ): Promise<void> {
    const wanted = (chosen ?? draft.tag_ids ?? []).map(String);
    if (!wanted.length && !(draft.ai_tag_ids ?? []).length) return;
    const alive = new Set((await this.tags.list(tenantId)).items.map((t) => String(t.id)));
    await this.tags.applyToNewTask(tenantId, { userId: actorId }, taskId, projectId, {
      tagIds: wanted.filter((id) => alive.has(id)),
      suggestedTagIds: (draft.ai_tag_ids ?? []).map(String),
    });
  }

  /**
   * Сохранить правку черновика, не создавая задачу.
   *
   * ИИ формулирует черновик, а не готовую задачу: имя расслышано неточно, поручение
   * сжато до неузнаваемости, исполнитель определён по последней реплике. Дать
   * исправить это ДО создания дешевле, чем потом чинить задачу на доске — и честнее
   * по отношению к тому, кому она достанется.
   */
  async updateDraft(tenantId: string, draftId: string, patch: DraftPatch) {
    const draft = await this.repo.draft(tenantId, draftId);
    if (!draft) throw AppException.notFound('Черновик не найден');
    if (draft.status !== 'pending' && draft.status !== 'failed') throw AppException.conflict('Черновик уже обработан');
    if (patch.title !== undefined && !String(patch.title).trim()) {
      throw AppException.validation('Название задачи не может быть пустым');
    }
    await this.repo.markEdited(draftId, editedFields(draft, patch));
    const updated = await this.repo.updateDraft(tenantId, draftId, patch);
    /*
      #4902, п. 11: хозяин переназначил задачу (часто — после «не моё»): прежний ответ к
      новому исполнителю не относится, и тот получает свой личный список.
    */
    if (patch.assigneeId !== undefined && String(patch.assigneeId ?? '') !== String(draft.assignee_id ?? '')) {
      await this.db.query(
        `UPDATE meeting_task_drafts SET confirm_state = NULL, confirmed_at = NULL, confirmed_by = NULL WHERE id = $1`, [draftId],
      ).catch(() => undefined);
      if (patch.assigneeId) void this.recap?.assigneeChanged(tenantId, String(draft.meeting_id)).catch(() => undefined);
    }
    return updated ?? draft;
  }

  /**
   * Задача родилась на созвоне (ТЗ-25): у неё есть источник. Фрагмент записи с
   * поручением (вырезается фоном — задача его не ждёт), запись в истории задачи и
   * обещание из той же реплики привязывается к задаче, а не живёт отдельно (§38).
   */
  private async afterDraftApplied(
    tenantId: string, actorId: string, draft: DraftRow, taskId: string, projectId: string,
    audio: 'allow' | 'none' | undefined, deferCut: boolean,
  ): Promise<void> {
    const sec = draft.source_sec == null ? null : Number(draft.source_sec);
    const meeting = await this.repo.get(tenantId, draft.meeting_id);
    let proof: 'attached' | 'needs_consent' | 'none' = 'none';
    if (sec != null) {
      proof = await this.proofs.attach({
        tenantId, actorId, taskId, meetingId: draft.meeting_id, draftId: String(draft.id), projectId, sourceSec: sec, consent: audio,
      }).catch(() => 'none' as const);
      if (proof === 'attached' && !deferCut) void this.proofs.cutPending(tenantId, draft.meeting_id);
      await this.repo.linkCommitment(tenantId, draft.meeting_id, sec, taskId).catch(() => undefined);
    }
    await this.activity.log(tenantId, taskId, actorId, 'from_meeting', {
      meetingId: String(draft.meeting_id), meetingTitle: meeting?.title ?? 'встреча', sec, audio: proof === 'attached',
    }).catch(() => undefined);
  }

  /**
   * «Создать выбранные задачи» (ТЗ-22, §15–17). Пакет — это сама встреча: у неё есть
   * номер, состав и состояние каждого черновика. Упавший пункт не отменяет остальные
   * и остаётся черновиком с причиной; повтор создаёт только его — созданный черновик
   * второй раз не применяется (занятие черновика атомарно).
   */
  async createBatch(tenantId: string, actorId: string, meetingId: string, items: (DraftPatch & { draftId: string })[], confirmAll = false) {
    const drafts = await this.repo.drafts(tenantId, meetingId);
    const own = new Map(drafts.map((d) => [String(d.id), d]));
    const created: { draftId: string; taskId: string; title: string }[] = [];
    const failed: { draftId: string; error: string }[] = [];
    let skipped = 0;
    for (const it of items.slice(0, 40)) {
      const d = own.get(String(it.draftId));
      if (!d) { failed.push({ draftId: String(it.draftId), error: 'Черновик не из этой встречи' }); continue; }
      if (d.status === 'applied') { skipped++; continue; } // уже создан — повтор пакета дублей не даёт
      const { draftId, ...patch } = it;
      try {
        const task = await this.applyDraft(tenantId, actorId, String(draftId), Object.keys(patch).length ? patch : undefined, { deferCut: true });
        created.push({ draftId: String(draftId), taskId: String(task.id), title: task.title });
      } catch (e) {
        failed.push({ draftId: String(draftId), error: e instanceof AppException ? e.message : 'Не удалось создать задачу' });
      }
    }
    // фрагменты всех задач пакета — одним скачиванием записи, фоном (§49)
    if (created.length) void this.proofs.cutPending(tenantId, meetingId);
    // #4787, п. 11: задачи связаны со встречей — видны в её карточке «после»
    if (created.length) void this.calendarCard?.linkFromMeeting(tenantId, meetingId, created.map((c) => c.taskId), actorId).catch(() => undefined);
    if (confirmAll) await this.postcall.markConfirmAll(tenantId, meetingId).catch(() => undefined);
    return { created, failed, skipped };
  }

  async rejectDraft(tenantId: string, draftId: string) {
    const draft = await this.repo.draft(tenantId, draftId);
    if (!draft) throw AppException.notFound('Черновик не найден');
    await this.repo.markDraftRejected(draftId);
    return { rejected: true };
  }
}

/**
 * Имя, прозвучавшее на встрече → сотрудник. При неоднозначности возвращаем null:
 * лучше пустой исполнитель, который заполнит человек, чем задача на не того.
 */
/**
 * Проект или колонка по названию, как оно прозвучало.
 *
 * Точное совпадение, затем вхождение — речь редко воспроизводит название
 * дословно: «в текстах», «колонка Тексты». Неоднозначность оставляем пустой:
 * положить задачу не туда хуже, чем не положить никуда.
 */
export function matchNamed<T extends { id: string; name: string }>(items: T[], hint: string | null): T | null {
  if (!hint) return null;
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').trim();
  const needle = norm(hint);
  if (needle.length < 2) return null;

  const exact = items.filter((x) => norm(x.name) === needle);
  if (exact.length === 1) return exact[0];

  const partial = items.filter((x) => norm(x.name).includes(needle) || needle.includes(norm(x.name)));
  return partial.length === 1 ? partial[0] : null;
}

export function matchTeamMember(team: { id: string; full_name: string }[], hint: string | null): string | null {
  if (!hint) return null;
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').trim();
  const needle = norm(hint);
  if (needle.length < 2) return null;

  const exact = team.filter((u) => norm(u.full_name) === needle);
  if (exact.length === 1) return exact[0].id;

  const byToken = team.filter((u) => norm(u.full_name).split(/\s+/).includes(needle));
  if (byToken.length === 1) return byToken[0].id;

  const byPrefix = team.filter((u) => norm(u.full_name).startsWith(needle));
  return byPrefix.length === 1 ? byPrefix[0].id : null;
}

/** Подписка службы итогов (#4902) на конвейер встреч. */
export interface RecapHooks {
  afterAnalysis(tenantId: string, meetingId: string): Promise<void>;
  onFailed(tenantId: string, meetingId: string): Promise<void>;
  assigneeChanged(tenantId: string, meetingId: string): Promise<void>;
}

/** Правка черновика: то, что человек может поменять до создания задачи. */
export interface DraftPatch {
  title?: string; description?: string | null; assigneeId?: string | null; projectId?: string | null;
  deadlineAt?: string | null; priority?: string | null;
  /** теги (#4604): набор целиком */
  tagIds?: string[];
  /** фрагмент записи (ТЗ-25): разрешить показать тем, кто встречу не видит, или без аудио */
  audio?: 'allow' | 'none';
}

/** Что из услышанного ИИ человек исправил: название, исполнителя, проект, срок (§52). */
function editedFields(draft: DraftRow, patch: DraftPatch): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');
  if (patch.title !== undefined && !same(patch.title?.trim(), draft.title)) out.push('title');
  if (patch.assigneeId !== undefined && !same(patch.assigneeId, draft.assignee_id)) out.push('assignee');
  if (patch.projectId !== undefined && !same(patch.projectId, draft.project_id)) out.push('project');
  if (patch.tagIds !== undefined && !same([...patch.tagIds].sort().join(','), [...(draft.tag_ids ?? [])].map(String).sort().join(','))) out.push('tags');
  if (patch.deadlineAt !== undefined) {
    const was = draft.deadline_at ? new Date(draft.deadline_at).toISOString().slice(0, 10) : '';
    const now = patch.deadlineAt ? new Date(patch.deadlineAt).toISOString().slice(0, 10) : '';
    if (was !== now) out.push('deadline');
  }
  return out;
}

/** Сколько черновиков отдавать модели на подбор тегов одновременно. */
const TAG_PARALLEL = 4;

/** Сколько дорожек созвона расшифровывать одновременно. */
const TRANSCRIBE_PARALLEL = 3;

/** Выполнить по элементам не больше `limit` разом; первая ошибка обрывает всё, как и раньше. */
async function inPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * #4920: человеку не показываем «OpenAI» и «ключ» — ему нужно знать, что делать, а не
 * чем мы распознаём. Пустая расшифровка — это запись без слов (тишина, выключенный микрофон).
 */
const SPEECH_EMPTY = 'В записи не нашлось речи — возможно, был выключен микрофон. Если говорили, нажмите «Разобрать заново».';

/** Обрыв связи с сервисом распознавания (не ответ с ошибкой): «fetch failed», сброс, тайм-аут. */
function isNetworkError(e: unknown): boolean {
  const err = e as { message?: string; name?: string; cause?: { code?: string } };
  return err?.message === 'fetch failed' || err?.name === 'TimeoutError'
    // сервис перегружен или временно упал — кусок записи повторяем, а не теряем встречу
    || /^Whisper HTTP (408|429|5\d\d)\b/.test(err?.message ?? '')
    || /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|UND_ERR_)/.test(err?.cause?.code ?? '');
}

/**
 * #4920: созвон 06.11 упал на одном «fetch failed» — до OpenAI ходим через канал, и он
 * изредка рвётся. Повтор после паузы дешевле, чем потерянный разбор встречи.
 */
async function retryOnNetwork<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !isNetworkError(e)) throw e;
      await new Promise((r) => setTimeout(r, 5_000 * i));
    }
  }
}

/** ИИ не ответил, хотя ключ есть: кончились деньги на API, ключ отозван, сбой провайдера. */
class AiUnavailableError extends Error {
  constructor() { super('ИИ не ответил — закончились средства на API или недоступен ключ'); }
}

/** Текст ошибки встречи для экрана: сбой ИИ — отдельно от проблем с записью. */
function meetingError(e: unknown): string {
  if (e instanceof AiUnavailableError) {
    return 'ИИ не ответил при разборе. Нажмите «Разобрать заново» чуть позже: стенограмма сохранена.';
  }
  if (isNetworkError(e)) return 'Сервис распознавания речи не ответил. Запись сохранена — нажмите «Разобрать заново».';
  return describeFfmpegError(e);
}

