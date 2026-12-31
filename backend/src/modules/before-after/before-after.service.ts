import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { trackBackground } from '../../common/background-work';
import { ProjectViewer } from '../../common/access/project-visibility';
import { AppException } from '../../common/http/app-exception';
import { whenHuman } from '../../common/time/human';
import { AiService } from '../ai/ai.service';
import { FilesService } from '../files/files.service';
import { detectKind, extractText } from '../knowledge/file-text';
import { PushService } from '../notifications/push.service';
import { PromptsService } from '../prompts/prompts.service';
import { RealtimeService } from '../realtime/realtime.service';
import { PdfRenderer } from '../reports/pdf.renderer';
import { renderBeforeAfterHtml } from './before-after.html';
import { BASIS_RULE, CHECK_FALLBACK, CHECK_PROMPT, SPLIT_FALLBACK, SPLIT_PROMPT } from './before-after.prompt';
import { BeforeAfterRepository, CheckTaskRow, ReportRow } from './before-after.repository';
import {
  afterReasonNeeded, ASK_RESULT_TEXT, autoWorthy, chatReport, CheckItem, emptyReport, nothingToCompare, CheckKind, descriptionCallsExample, descriptionImageContext, descriptionImageIds,
  descriptionText, fingerprint, hasProblems, headline, initialRole, isImage, ItemSource, kindByRules, MANUAL_ROLES,
  ManualRole, matchShots, MaterialFile, ModelItem, needsResult, parseChange, parseCheck, parseSplit, RawItem,
  noAfterComment, noAfterMessage, noAfterReasonOf, resultMessage, ruleRole, seesImages, settleVerdict, Shot,
  sideOf, splitItems, summarize,
} from './before-after.rules';
import { LinkReader, Opened, SnapshotRow } from './link-reader.service';
import { LINKS_RULE, linkLines, LinkResult, Links, missingWords, namedDocs, pickLinks, relevantText, textDiff } from './link-rules';

/** Ключ расхода в «Лимиты ИИ» и в каталоге usage-catalog. */
export const BEFORE_AFTER_FEATURE = 'task_before_after';
/** #5758: та же проверка, но со страницей или документом по ссылке — отдельной строкой в «Расходе ИИ». */
export const LINK_CHECK_FEATURE = 'task_link_check';
/** Открытые страницы: своим браузером, веб-кредитов не тратят. */
export const BEFORE_AFTER_SHOT_FEATURE = 'before_after_shot';

/** Картинок в одном запросе к модели: дальше дорожает, а внимание модели размывается. */
const MAX_IMAGES = 10;
/** Крупнее не шлём: провайдеры режут запрос, а толку от 4К-снимка не больше. */
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/** В PDF картинка покрупнее допустима, но не бесконечно. */
const PDF_IMAGE_BYTES = 5 * 1024 * 1024;
/** Знаков из каждого документа «стало» (результат агента в .docx). */
const DOC_CHARS = 5000;
/** Ручных запусков в час на человека. */
const PER_USER_HOUR = 20;
/** Отчётов в сутки на компанию — и ручных, и автоматических. */
const PER_TENANT_DAY = 300;
/** Пауза перед автозапуском: файл, приложенный сразу после «Сдать», должен попасть в отчёт. */
const AUTO_DELAY_MS = 45_000;
/** Знаков страниц и документов на одну проверку — на все ссылки вместе (потолок ~30 тыс. токенов). */
const LINK_CHARS = 18_000;
/** Ждут снимка «было»: длиннее очередь — значит, задачи заводят пачкой, и снимать каждую поздно. */
const MAX_WAITING = 20;
/** Задача «сам себе» без единого перехода: граница «до/после» — через столько после создания. */
const SELF_TASK_GRACE_MS = 10 * 60_000;

/** Этапы сдачи: перенос сюда запускает проверку сам (ТЗ-30, типы колонок). */
export const HANDOFF_STAGES = new Set(['review', 'testing', 'approval', 'done']);

interface Collected {
  checklist: { text: string; done: boolean }[];
  description: string | null;
  descText: string;
  /** Снимки по ролям: «было», «стало», образцы постановщика, справка и «не относится». */
  before: Shot[];
  after: Shot[];
  examples: Shot[];
  others: Shot[];
  /** Роли, выбранные руками: fileId → роль. */
  manual: Record<string, ManualRole>;
  sizes: Map<string, number>;
  afterDocs: { fileId: string; name: string; mime: string; size: number }[];
  afterMessages: { id: string; author: string | null; body: string; at: Date }[];
  /** #4748: причина, по которой исполнитель сдал без снимков «после» (последняя). */
  noAfterReason: string | null;
  links: Links;
  /** Документы и заметки Инфоцентра, названные в ТЗ. */
  hub: { id: string; title: string; kind: string; file_id: string | null; file_name: string | null; content_type: string | null; body: string | null }[];
  /** Документы постановщика: исходный вид того, что исполнитель вернёт новым файлом. */
  beforeDocs: { fileId: string; name: string; mime: string; size: number }[];
  fp: string;
  doers: string[];
}

export interface ReportDto {
  id: string;
  version: number;
  status: ReportRow['status'];
  trigger: ReportRow['trigger'];
  requestedBy: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  mode: ReportRow['mode'];
  model: string | null;
  items: CheckItem[];
  summary: Record<string, unknown>;
  error: string | null;
}

function toDto(r: ReportRow): ReportDto {
  return {
    id: r.id, version: Number(r.version), status: r.status, trigger: r.trigger, requestedBy: r.requested_by_name,
    createdAt: r.created_at, finishedAt: r.finished_at, mode: r.mode, model: r.model,
    items: (r.items ?? []) as CheckItem[], summary: r.summary ?? {}, error: r.error,
  };
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
/**
 * Отчёт «было/стало» (#4657).
 *
 * Заказчик: постановщик должен глазами пробежать отчёт и увидеть, внесены ли правки,
 * вместо того чтобы самому открывать сайт и сверять по скриншотам. Поэтому отчёт —
 * не текст в переписке, а пары снимков по пунктам: слева исходный вид с замечаниями,
 * справа результат, и вердикт по каждому пункту.
 *
 * Как устроено:
 * 1. Пункты и привязку снимков считают правила (before-after.rules): чек-лист, список
 *    в описании, автор и время каждого файла. Модель дробит описание, только если
 *    правила пунктов не нашли.
 * 2. В ТЗ есть ссылка — открываем сами (#5758, link-reader): страницу снимаем с компьютера и
 *    телефона и читаем, документ читаем; исходный вид снят, когда задачу поставили.
 * 3. Модель компании смотрит пары и говорит по пункту «исправлено / нет / не понять».
 *    Последнее слово — за кодом: без «стало» — «результат не приложен», без модели —
 *    «проверьте глазами». Отчёт строится и без ключа ИИ.
 * 4. Каждый запуск — новая версия; ничего не изменилось — новой не будет.
 */
@Injectable()
export class BeforeAfterService {
  private readonly log = new Logger('BeforeAfter');
  /** Окно частоты на человека: время запусков за последний час. */
  private readonly hits = new Map<string, number[]>();
  /** Отложенные автозапуски: повторная сдача в течение паузы переносит запуск. */
  private readonly timers = new Map<string, { timer: NodeJS.Timeout; done: () => void }>();

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly repo: BeforeAfterRepository,
    private readonly ai: AiService,
    private readonly prompts: PromptsService,
    private readonly files: FilesService,
    private readonly push: PushService,
    private readonly reader: LinkReader,
    private readonly pdfRenderer: PdfRenderer,
    private readonly realtime: RealtimeService,
  ) {}

  // ───────────── для экрана ─────────────

  /** #4896: последний отчёт кратко — номер и версия; нет готового — null. */
  async latestMeta(tenantId: string, taskId: string, viewer: ProjectViewer) {
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    const r = await this.repo.latest(tenantId, taskId);
    return r && r.status === 'ready' ? { id: String(r.id), version: Number(r.version) } : null;
  }

  /** Вкладка «Было/стало»: последние версии, текущий отчёт и что можно сделать. */
  async overview(tenantId: string, taskId: string, viewer: ProjectViewer) {
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    const [rows, current, collected] = await Promise.all([
      this.repo.list(tenantId, taskId),
      this.repo.latest(tenantId, taskId),
      this.collect(tenantId, task),
    ]);
    // список и последний отчёт читаются одновременно: отчёт мог дописаться между запросами
    const lastReady = current?.status === 'ready' ? current : rows.find((r) => r.status === 'ready');
    return {
      task: this.taskMeta(task, viewer, collected.doers),
      versions: rows.map((r) => ({
        id: r.id, version: Number(r.version), status: r.status, trigger: r.trigger,
        createdAt: r.created_at, requestedBy: r.requested_by_name, summary: r.summary ?? {},
      })),
      current: current ? toDto(current) : null,
      /** Материалы (или роли снимков) поменялись после последней готовой проверки — повод пересобрать. */
      changed: lastReady ? lastReady.fingerprint !== collected.fp : null,
      materials: {
        before: collected.before.length, after: collected.after.length, examples: collected.examples.length,
        messages: collected.afterMessages.length,
      },
      /** Роли, выбранные руками, — переключатель у снимка показывает их сразу, до пересборки. */
      roles: collected.manual,
    };
  }

  /**
   * Роль снимка руками: «Было / Образец / Стало / Не относится» (null — как решит система).
   *
   * Менять может постановщик, исполнитель и соисполнители, руководство. Отчёт сам не
   * пересобирается: роль входит в отпечаток, вкладка предложит «Пересобрать отчёт».
   */
  async setShotRole(tenantId: string, taskId: string, fileId: string, role: string | null, viewer: ProjectViewer) {
    if (viewer.role === 'client') throw AppException.forbidden('Доступно сотрудникам компании');
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    const doers = await this.repo.doers(tenantId, task.id, task.assignee_id);
    if (!this.taskMeta(task, viewer, doers).canSetRoles) {
      throw AppException.forbidden('Роль снимка меняют постановщик, исполнитель или руководитель');
    }
    if (role !== null && !MANUAL_ROLES.includes(role as ManualRole)) throw AppException.validation('Неизвестная роль снимка');
    const ok = await this.repo.setShotRole(tenantId, task.id, fileId, role, String(viewer.userId));
    if (!ok) throw AppException.notFound('Снимок не найден в задаче');
    return { fileId: String(fileId), role };
  }

  /**
   * #4748: сдают задачу со снимками «было», а снимков «после» (и документа результата) нет —
   * причину спросят в окне сдачи. Ошибка сбора материалов сдачу не держит.
   */
  async needsAfterReason(tenantId: string, taskId: string): Promise<boolean> {
    const task = await this.repo.task(tenantId, taskId);
    if (!task) return false;
    try {
      const c = await this.collect(tenantId, task);
      if (!afterReasonNeeded(c)) return false;
      // #5758: результат по ссылке из ТЗ проверка откроет сама — исполнителю хватит «сделал»
      const byLink = c.links.open.some((l) => l.from === 'task');
      return !(byLink && (await this.repo.autoCheckOn(tenantId)) && (await this.ai.hasModel(tenantId)));
    } catch { return false; }
  }

  /** Причина без снимков «после» — комментарием исполнителя: её видят в обсуждении, отчёт находит по метке. */
  async recordNoAfterReason(tenantId: string, taskId: string, actorId: string, reason: string): Promise<void> {
    const { TaskCardService } = await import('../taskcard/taskcard.service');
    const cards = this.moduleRef.get(TaskCardService, { strict: false });
    await cards.addComment(tenantId, taskId, actorId, noAfterComment(reason), false);
  }

  /**
   * «Попросить результат»: комментарий исполнителю в обсуждение задачи — один раз на
   * отчёт и не чаще раза в сутки по задаче, сколько бы раз ни нажали.
   */
  async askResult(tenantId: string, taskId: string, reportId: string, viewer: ProjectViewer) {
    if (viewer.role === 'client') throw AppException.forbidden('Доступно сотрудникам компании');
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    const row = await this.repo.get(tenantId, task.id, reportId);
    if (!row || row.status !== 'ready') throw AppException.notFound('Готовый отчёт не найден');
    const name = (await this.repo.userName(tenantId, String(viewer.userId))) ?? '—';
    if (!(await this.repo.markAskedResult(tenantId, task.id, row.id, name))) return { sent: false };
    try {
      // карточка задачи зависит от задач, задачи — от нас: берём её лениво, без цикла импортов
      const { TaskCardService } = await import('../taskcard/taskcard.service');
      const cards = this.moduleRef.get(TaskCardService, { strict: false });
      await cards.addComment(tenantId, task.id, String(viewer.userId), ASK_RESULT_TEXT, false);
    } catch (e) {
      await this.repo.unmarkAskedResult(tenantId, row.id).catch(() => undefined);
      throw e;
    }
    return { sent: true };
  }

  /** «Проверено» у пункта чек-листа приёмки: ставит постановщик или руководство. */
  async setChecked(tenantId: string, taskId: string, reportId: string, n: number, checked: boolean, viewer: ProjectViewer) {
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    if (!this.taskMeta(task, viewer, []).canCheck) throw AppException.forbidden('Отмечать пункты может постановщик или руководитель');
    const row = await this.repo.get(tenantId, task.id, reportId);
    if (!row || row.status !== 'ready') throw AppException.notFound('Готовый отчёт не найден');
    if (!Number.isInteger(n) || n < 1 || n > (row.items ?? []).length) throw AppException.validation('Нет такого пункта');
    const name = (await this.repo.userName(tenantId, String(viewer.userId))) ?? '—';
    await this.repo.setChecked(tenantId, task.id, row.id, n, checked, name);
    const fresh = await this.repo.get(tenantId, task.id, row.id);
    return fresh ? toDto(fresh) : toDto(row);
  }

  async get(tenantId: string, taskId: string, reportId: string, viewer: ProjectViewer): Promise<ReportDto> {
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    const row = await this.repo.get(tenantId, taskId, reportId);
    if (!row) throw AppException.notFound('Отчёт не найден');
    return toDto(row);
  }

  /**
   * «Проверить было/стало».
   *
   * Отвечает сразу: работа (снимки, модель) идёт фоном, экран опрашивает статус.
   * Идёт проверка — показываем её, а не запускаем вторую; материалы те же, что
   * у последнего готового отчёта, — его же и возвращаем с пометкой unchanged.
   */
  async run(tenantId: string, taskId: string, viewer: ProjectViewer, post = false): Promise<{ report: ReportDto; unchanged: boolean }> {
    if (viewer.role === 'client') throw AppException.forbidden('Проверка доступна сотрудникам компании');
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');

    const latest = await this.repo.latest(tenantId, taskId);
    if (latest?.status === 'running') return { report: toDto(latest), unchanged: false };

    const collected = await this.collect(tenantId, task);
    const ready = await this.repo.latestReady(tenantId, taskId);
    if (ready && ready.fingerprint === collected.fp) {
      const row = await this.repo.get(tenantId, taskId, ready.id);
      // прошлый раз ИИ не ответил — материалы те же, но проверить стоит заново
      // #5758: «Проверить ещё раз» открывает ссылки заново — страницу могли поправить без единого слова в задаче
      if (row && !(post && (row.summary?.aiFail || collected.links.open.length || collected.hub.length))) return { report: toDto(row), unchanged: true };
    }

    await this.checkRate(tenantId, String(viewer.userId));
    const id = await this.repo.create(tenantId, taskId, 'manual', String(viewer.userId), collected.fp);
    const row = id ? await this.repo.get(tenantId, taskId, id) : await this.repo.latest(tenantId, taskId);
    if (!row) throw AppException.conflict('Не удалось начать проверку — попробуйте ещё раз');
    if (id) void trackBackground(this.execute(tenantId, task, id, 'manual', String(viewer.userId), collected, post));
    return { report: toDto(row), unchanged: false };
  }

  /** #5753: «Проверить ещё раз» под итогом в чате: исполнитель дополнил отчёт — сообщение обновится на месте. */
  async recheck(tenantId: string, taskId: string, viewer: ProjectViewer) {
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    if (!this.taskMeta(task, viewer, await this.repo.doers(tenantId, task.id, task.assignee_id)).canSetRoles) {
      throw AppException.forbidden('Проверить ещё раз могут постановщик, исполнитель или руководитель');
    }
    return this.run(tenantId, taskId, viewer, true);
  }

  /**
   * Автозапуск после сдачи (перенос в проверку/тестирование/согласование/готово).
   *
   * Отложен: агент и люди часто прикладывают файл сразу ПОСЛЕ «Сдать», и отчёт без
   * него был бы отчётом «результат не приложен». Повторная сдача в паузе переносит
   * запуск. Пауза и сама работа — в trackBackground: выкладка их дождётся.
   */
  scheduleAuto(tenantId: string, taskId: string, actorId: string | null): void {
    const key = `${tenantId}:${taskId}`;
    const prev = this.timers.get(key);
    if (prev) { clearTimeout(prev.timer); prev.done(); }
    const delay = Number(process.env.BEFORE_AFTER_AUTO_DELAY_MS ?? AUTO_DELAY_MS);
    void trackBackground(new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(key);
        this.runAuto(tenantId, taskId, actorId)
          .catch((e) => this.log.warn(`автопроверка задачи ${taskId}: ${(e as Error).message}`))
          .finally(resolve);
      }, delay);
      timer.unref?.();
      this.timers.set(key, { timer, done: resolve });
    }));
  }

  /** Сама автопроверка: условия, отпечаток, работа целиком (не фоном — её ждёт scheduleAuto). */
  async runAuto(tenantId: string, taskId: string, actorId: string | null): Promise<string | null> {
    const task = await this.repo.task(tenantId, taskId);
    if (!task) return null;
    // Проверять некому: постановщика нет или задачу сдаёт он сам — смотрит своими глазами.
    if (!task.created_by || (actorId && String(actorId) === String(task.created_by))) return null;
    // #5753: проверяем каждую сдачу, есть файлы или только слова; одна сдача — одна проверка
    if (!(await this.repo.autoCheckOn(tenantId))) return null;
    const collected = await this.collect(tenantId, task);
    // ИИ в компании не подключён вовсе — отчёт глазами имеет смысл только со снимками
    if (!autoWorthy(collected) && !(await this.ai.hasModel(tenantId)) && !(await this.ai.limitExhausted(tenantId))) return null;

    const latest = await this.repo.latest(tenantId, taskId);
    if (latest?.status === 'running') return null;
    if (await this.repo.handoffChecked(tenantId, taskId)) return null;
    if ((await this.repo.countToday(tenantId)) >= PER_TENANT_DAY) return null;

    const id = await this.repo.create(tenantId, taskId, 'auto', actorId, collected.fp);
    if (!id) return null;
    await this.execute(tenantId, task, id, 'auto', actorId, collected);
    return id;
  }

  /** PDF-версия отчёта: те же пункты и снимки, картинки внутри файла — печать идёт без сети. */
  async pdf(tenantId: string, taskId: string, reportId: string, viewer: ProjectViewer) {
    const task = await this.repo.visibleTask(tenantId, taskId, viewer);
    if (!task) throw AppException.notFound('Задача не найдена');
    const row = await this.repo.get(tenantId, taskId, reportId);
    if (!row || row.status !== 'ready') throw AppException.notFound('Готовый отчёт не найден');
    const report = toDto(row);
    const ids = new Set<string>();
    const loose = (report.summary.loose ?? {}) as { before?: Shot[]; after?: Shot[] };
    for (const it of report.items) for (const s of [...it.before, ...it.after]) ids.add(s.fileId);
    for (const s of [...(loose.before ?? []), ...(loose.after ?? [])]) ids.add(s.fileId);
    for (const s of (report.summary.examples ?? []) as Shot[]) ids.add(s.fileId);
    const images = new Map<string, string>();
    let total = 0;
    for (const id of ids) {
      if (total > 40 * 1024 * 1024) break;
      const got = await this.bytes(tenantId, id, PDF_IMAGE_BYTES).catch(() => null);
      if (!got || !isImage(got.mime)) continue;
      total += got.buf.length;
      images.set(id, `data:${got.mime};base64,${got.buf.toString('base64')}`);
    }
    const html = renderBeforeAfterHtml({ title: task.title, taskId: task.id, report, images });
    const footer = `<div style="font-family:Inter,'DejaVu Sans',sans-serif;font-size:7px;width:100%;padding:0 12mm;color:#94a3b8;display:flex;justify-content:space-between">
      <span>Было/стало · задача #${task.id} · версия ${report.version}</span>
      <span>стр. <span class="pageNumber"></span> из <span class="totalPages"></span></span></div>`;
    const buffer = await this.pdfRenderer.render(html, footer);
    return {
      buffer,
      fileName: `Было-стало — задача ${task.id}, версия ${report.version}.pdf`,
      asciiName: `before-after-task-${task.id}-v${report.version}.pdf`,
    };
  }

  // ───────────── сбор материалов ─────────────

  private taskMeta(task: CheckTaskRow, viewer: ProjectViewer, doers: string[]) {
    const isCreator = !!task.created_by && String(task.created_by) === String(viewer.userId);
    const pending = task.approval_state === 'pending';
    const lead = viewer.role === 'owner' || viewer.role === 'manager';
    const staff = viewer.role !== 'client';
    return {
      id: task.id, title: task.title, projectId: task.project_id,
      approvalPending: pending,
      /** Принять или вернуть может постановщик и владелец — как в самой задаче. */
      canDecide: pending && (isCreator || viewer.role === 'owner'),
      isCreator,
      closed: !!task.closed_at,
      /** Роль снимка руками: постановщик, исполнитель и соисполнители, руководство. */
      canSetRoles: staff && (isCreator || lead || doers.includes(String(viewer.userId))),
      /** «Проверено» в чек-листе приёмки — для постановщика (и руководства). */
      canCheck: staff && (isCreator || lead),
      /** «Попросить результат» — любому сотруднику, кроме самого исполнителя. */
      canAsk: staff && !doers.includes(String(viewer.userId)),
    };
  }

  /**
   * Всё, из чего строится отчёт, — и отпечаток этого «всего».
   *
   * Сторона каждого файла — по автору (sideOf): постановщик и прочие — замечания,
   * исполнитель и соисполнители — результат; задача «сам себе» — по времени.
   */
  private async collect(tenantId: string, task: CheckTaskRow): Promise<Collected> {
    const [checklistRows, attachments, comments, doers, agent, firstMove, roleRows] = await Promise.all([
      this.repo.checklist(tenantId, task.id),
      this.repo.attachments(tenantId, task.id),
      this.repo.comments(tenantId, task.id),
      this.repo.doers(tenantId, task.id, task.assignee_id),
      this.repo.agentOutput(tenantId, task.id),
      this.repo.firstTransition(tenantId, task.id),
      this.repo.shotRoles(tenantId, task.id),
    ]);
    const checklist = checklistRows.map((c) => ({ text: String(c.text ?? ''), done: !!c.is_done }));
    const descImages = descriptionImageIds(task.description);
    const descContext = descriptionImageContext(task.description);
    const manual: Record<string, ManualRole> = {};
    for (const r of roleRows) if (MANUAL_ROLES.includes(r.role)) manual[String(r.file_id)] = r.role;
    // описание прямо называет вложения образцом («образец отчёта — на скринах»)
    const descSaysExample = descriptionCallsExample(descriptionText(task.description));
    const people = {
      creatorId: task.created_by,
      doers: new Set(doers),
      boundary: firstMove ?? new Date(new Date(task.created_at).getTime() + SELF_TASK_GRACE_MS),
      agentFiles: new Set(agent.fileIds),
      descriptionFiles: new Set(descImages),
    };

    const before: Shot[] = [];
    const after: Shot[] = [];
    const examples: Shot[] = [];
    const others: Shot[] = [];
    const sizes = new Map<string, number>();
    const afterDocs: Collected['afterDocs'] = [];
    const beforeDocs: Collected['beforeDocs'] = [];
    for (const a of attachments) {
      const f: MaterialFile = {
        fileId: String(a.file_id), name: a.file_name, mime: a.content_type, uploadedBy: a.uploaded_by,
        uploaderName: a.author, at: new Date(a.created_at), caption: a.caption,
      };
      const side = sideOf(f, people);
      sizes.set(f.fileId, Number(a.size_bytes) || 0);
      if (isImage(f.mime)) {
        const inDesc = people.descriptionFiles.has(f.fileId);
        const shot: Shot = {
          fileId: f.fileId, name: f.name, mime: f.mime, by: f.uploaderName, at: iso(f.at),
          origin: inDesc ? 'description' : f.caption != null ? 'comment' : 'attachment',
          caption: f.caption ? f.caption.replace(/\s+/g, ' ').trim().slice(0, 300) : null,
        };
        // роль: руками → результат исполнителя → правила по словам рядом со снимком
        const rule = ruleRole({
          context: inDesc ? descContext.get(f.fileId) : f.caption,
          // общая фраза описания — только для снимков без собственной подписи
          descriptionCallsExample: descSaysExample && (inDesc ? !descContext.get(f.fileId) : !f.caption?.trim()),
        });
        const r = initialRole(side, manual[f.fileId], rule);
        shot.role = r.role;
        shot.roleBy = r.by;
        if (r.role === 'before') before.push(shot);
        else if (r.role === 'after') after.push(shot);
        else if (r.role === 'example') examples.push(shot);
        else others.push(shot);
      } else if (side === 'before' && !/^video\//i.test(f.mime) && detectKind(f.name, f.mime)) {
        beforeDocs.push({ fileId: f.fileId, name: f.name, mime: f.mime, size: Number(a.size_bytes) || 0 });
      } else if (side === 'after' && !/^video\//i.test(f.mime) && detectKind(f.name, f.mime)) {
        // документ исполнителя или агента — его текст и есть результат
        afterDocs.push({ fileId: f.fileId, name: f.name, mime: f.mime, size: Number(a.size_bytes) || 0 });
      }
    }
    // картинки описания — в том порядке, в каком стоят в тексте, а не по времени загрузки
    before.sort((x, y) => {
      const ix = descImages.indexOf(x.fileId);
      const iy = descImages.indexOf(y.fileId);
      if (ix >= 0 && iy >= 0) return ix - iy;
      if (ix >= 0) return -1;
      if (iy >= 0) return 1;
      return 0;
    });

    const agentComments = new Set(agent.commentIds);
    const selfTask = !task.created_by || people.doers.has(String(task.created_by)) || !people.doers.size;
    const doerComments = comments
      .filter((c) => agentComments.has(c.id) || (selfTask
        ? new Date(c.created_at).getTime() >= people.boundary.getTime()
        : !!c.author_id && people.doers.has(String(c.author_id))))
      .filter((c) => c.body.trim().length > 1);
    // #4748: «Снимков «после» нет: …» — причина, а не отчёт о результате
    let noAfterReason: string | null = null;
    for (const c of doerComments) noAfterReason = noAfterReasonOf(c.body) ?? noAfterReason;
    const afterMessages = doerComments
      .filter((c) => noAfterReasonOf(c.body) === null)
      .map((c) => ({ id: c.id, author: agentComments.has(c.id) ? 'ИИ-агент' : c.author, body: c.body, at: new Date(c.created_at) }));

    const descText = descriptionText(task.description);
    const tz = `${task.title}\n${descText}\n${checklist.map((i) => i.text).join('\n')}`;
    const named = task.created_by ? namedDocs(tz, await this.reader.hubDocs(tenantId, task.project_id, task.created_by).catch(() => [])) : [];
    // ссылка из Инфоцентра, названная в ТЗ словами, — та же ссылка из ТЗ
    const links = pickLinks([task.title, task.description, ...checklist.map((i) => i.text), ...named.map((d) => (d.kind === 'link' ? d.url : null))],
      afterMessages.map((m) => m.body), this.appHosts());
    const hub = named.filter((d) => d.kind !== 'link');
    const fp = fingerprint({
      t: task.title, d: descText, di: descImages,
      c: checklist.map((c) => [c.text, c.done]),
      b: before.map((s) => s.fileId), a: after.map((s) => s.fileId), ad: afterDocs.map((d) => d.fileId),
      m: afterMessages.map((m) => m.id), u: links.open.map((l) => l.url),
      ...(hub.length ? { h: hub.map((d) => d.id) } : {}),
      ...(noAfterReason ? { na: noAfterReason } : {}),
      // роли руками и образцы: поменял человек роль — «Пересобрать отчёт» даст новую версию.
      // Пусто — ключей нет: у старых отчётов отпечаток не меняется от одной выкладки.
      ...(examples.length || others.length || Object.keys(manual).length
        ? { e: examples.map((s) => s.fileId), o: others.map((s) => s.fileId), r: manual }
        : {}),
    });
    return {
      checklist, description: task.description, descText, before, after, examples, others, manual,
      sizes, afterDocs, beforeDocs, afterMessages, links, hub, fp, doers, noAfterReason,
    };
  }

  /** Рабочее приложение: ссылка на задачу в QEVO — не сайт, который правили. */
  private appHosts(): string[] {
    const hosts = ['app.qevo.one', 'web.qevo.app', 'my.qevo.app', 'app.anthill.team'];
    try { hosts.push(new URL(process.env.APP_BASE_URL || 'https://app.qevo.one').hostname); } catch { /* по умолчанию */ }
    return hosts;
  }

  // ───────────── ссылки из ТЗ (#5758) ─────────────

  private waiting = 0;

  /**
   * Исходный вид страниц и документов из ТЗ — сразу, как задачу поставили (или дописали в неё
   * ссылку до начала работы). Фоном: постановку не держит, не вышло — проверка обойдётся без «было».
   */
  snapshotLinks(tenantId: string, taskId: string): void {
    if (this.waiting >= MAX_WAITING) return;
    this.waiting++;
    void trackBackground(this.takeSnapshots(tenantId, String(taskId))
      .catch((e) => this.log.warn(`исходный вид, задача ${taskId}: ${(e as Error).message}`))
      .finally(() => { this.waiting--; }));
  }

  private async takeSnapshots(tenantId: string, taskId: string): Promise<void> {
    const task = await this.repo.task(tenantId, taskId);
    if (!task?.created_by || !(await this.repo.autoCheckOn(tenantId))) return;
    if (!/https?:/i.test(`${task.title} ${task.description ?? ''}`)) return;
    if (!(await this.ai.hasModel(tenantId))) return;
    // работа уже идёт — это был бы не исходный вид
    if (await this.repo.firstTransition(tenantId, taskId)) return;
    const have = new Set((await this.reader.snapshots(tenantId, taskId)).map((x) => x.url));
    const links = pickLinks([task.title, task.description], [], this.appHosts()).open.filter((l) => !have.has(l.url));
    if (!links.length) return;
    const tz = await this.reader.timezone(tenantId);
    for (const l of links) {
      const got = await this.reader.open(tenantId, taskId, task.created_by, l.url, {
        stamp: `Было · ${whenHuman(new Date(), tz)}`, pcParts: 3, feature: BEFORE_AFTER_SHOT_FEATURE,
      });
      if (!got.closed) await this.reader.saveSnapshot(tenantId, taskId, got);
    }
  }

  /** Открыть всё, на что ссылается ТЗ: страницы, документы по ссылке, документы Инфоцентра. */
  private async openLinks(tenantId: string, task: CheckTaskRow, c: Collected, actorId: string | null) {
    const tz = await this.reader.timezone(tenantId);
    const snaps = c.links.open.length ? await this.reader.snapshots(tenantId, task.id) : [];
    const n = c.links.open.length;
    const opened: Opened[] = [];
    for (const l of c.links.open) {
      opened.push(await this.reader.open(tenantId, task.id, actorId ?? String(task.created_by), l.url, {
        // чем больше ссылок, тем короче снимок каждой: картинок на запрос всего десять
        stamp: `Сейчас · ${whenHuman(new Date(), tz)}`, pcParts: n === 1 ? 3 : n === 2 ? 2 : 1, feature: BEFORE_AFTER_SHOT_FEATURE,
      }));
    }
    for (const d of c.hub) {
      let text = d.body ?? '';
      if (d.file_id) {
        const got = await this.bytes(tenantId, d.file_id, 15 * 1024 * 1024).catch(() => null);
        text = got ? (await extractText(got.buf, d.file_name ?? '', d.content_type ?? '').catch(() => null))?.text ?? '' : '';
      }
      opened.push({
        url: `Инфоцентр: ${d.title}`, kind: 'doc', title: d.title, text: text.trim(), shots: [], at: new Date().toISOString(),
        closed: text.trim() ? null : 'в документе не нашлось текста',
      });
    }
    const shot = (o: { fileId: string; name: string; view: string }, url: string, at: string, role: 'before' | 'after'): Shot => ({
      fileId: o.fileId, name: o.name, mime: 'image/jpeg', by: 'QEVO', at, origin: 'page', url, role, roleBy: 'rule',
      caption: `${role === 'before' ? 'При постановке' : 'Сейчас'}, ${o.view === 'phone' ? 'телефон' : 'компьютер'}`,
    });
    const after = opened.flatMap((o) => o.shots.map((x) => shot(x, o.url, o.at, 'after')));
    // «было» — только к открывшимся сейчас: без пары сравнивать не с чем
    const live = new Set(opened.filter((o) => !o.closed).map((o) => o.url));
    const before = snaps.filter((x) => live.has(x.url)).flatMap((x) => (x.shots ?? []).map((y) => shot(y, x.url, iso(x.taken_at) ?? '', 'before')));
    const results: LinkResult[] = opened.map(({ url, kind, title, at, closed }) => ({ url, kind, title, at, closed }));
    return { opened, snaps, before, after, results, lines: linkLines(results, c.links.skipped, (at) => whenHuman(at, tz) ?? '') };
  }

  /** Поле links для модели: текст сейчас и что изменилось с постановки. */
  private linksForModel(opened: Opened[], snaps: SnapshotRow[], items: CheckItem[]) {
    const words = items.map((i) => `${i.title} ${i.detail ?? ''}`);
    const live = opened.filter((o) => !o.closed).length || 1;
    return opened.map((o) => {
      if (o.closed) return { адрес: o.url, closed: o.closed };
      const was = snaps.find((x) => x.url === o.url);
      return { адрес: o.url, вид: o.kind === 'page' ? 'страница' : 'документ', название: o.title, ...relevantText(o.text, words, Math.floor(LINK_CHARS / live)), missing: missingWords(o.text, words), changed: textDiff(was?.body, o.text) };
    });
  }

  // ───────────── сама проверка ─────────────

  private async execute(
    tenantId: string, task: CheckTaskRow, reportId: string, trigger: 'manual' | 'auto', actorId: string | null, c: Collected, post = false,
  ): Promise<void> {
    try {
      if (nothingToCompare(c)) {
        const message = 'В задаче нет описания и чек-листа — сравнивать не с чем.';
        await this.repo.finish(tenantId, reportId, {
          items: [], summary: { ...summarize([]), nothing: true, kind: 'functional', headline: message, message, notes: [] },
          mode: 'ai', model: null, inputTokens: 0, outputTokens: 0,
        });
        this.realtime.emitScoped(tenantId, task.project_id, 'task.before_after', { taskId: task.id, reportId, status: 'ready' }, false);
        if (trigger === 'auto' || post) await this.postChat(tenantId, task, actorId, `Проверка от ИИ: ${message.charAt(0).toLowerCase()}${message.slice(1)}`, reportId, post);
        return;
      }
      const hasModel = await this.ai.hasModel(tenantId);
      let inputTokens = 0;
      let outputTokens = 0;
      const notes: string[] = [];

      // 1. Пункты
      const rule = splitItems({ checklist: c.checklist, description: c.description });
      let raw: RawItem[] = rule.items;
      let source: ItemSource = rule.source ?? 'whole';
      if (!raw.length && hasModel && c.descText.trim().length > 40) {
        const split = await this.splitByModel(tenantId, task, c.descText, actorId);
        inputTokens += split.input; outputTokens += split.output;
        if (split.items.length) { raw = split.items.map((title) => ({ title })); source = 'ai'; }
      }
      if (!raw.length) {
        raw = [{ title: task.title, detail: c.descText.slice(0, 600) || undefined }];
        source = 'whole';
      }

      // 2. Ссылки из ТЗ открываем сами — даже если исполнитель что-то приложил (#5758)
      const seen = await this.openLinks(tenantId, task, c, actorId);
      const live = seen.opened.some((o) => !o.closed);
      notes.push(...seen.lines);
      const afterAll = [...c.after, ...seen.after];
      const beforeAll = [...c.before, ...seen.before];

      // 3. Привязка снимков к пунктам. Образцы и справка к пунктам не привязываются:
      // это не «было», и пункт «без результата» они не делают.
      const b = matchShots(raw, beforeAll);
      const a = matchShots(raw, afterAll);
      const items: CheckItem[] = raw.map((r, i) => ({
        n: i + 1, title: r.title, detail: r.detail ?? null, source, done: r.done ?? null,
        change: parseChange(`${r.title} ${r.detail ?? ''}`),
        before: b.byItem[i], after: a.byItem[i], verdict: 'eyes', reason: '',
      }));
      let looseBefore = b.loose;
      let looseAfter = a.loose;
      let examples = [...c.examples];
      let others = [...c.others];

      // 4. Модель сравнивает — и заодно называет роль снимков постановщика и тип задачи
      const afterText = await this.afterText(tenantId, c, items);
      let modelItems = new Map<number, ModelItem>();
      let modelAnswered = false;
      let modelSees = false;
      let model: string | null = null;
      let modelSummary = '';
      let modelKind: CheckKind | null = null;
      // «Сделано» и ни одного файла — подтверждать нечем, модель для этого не нужна
      const bare = !afterAll.length && !c.afterDocs.length && c.afterMessages.every((m) => emptyReport(m.body));
      const skipped = bare && !live && !c.before.length && !c.examples.length;
      if (hasModel && !skipped) {
        const res = await this.askModel(tenantId, task, items, looseBefore, looseAfter, examples, afterText, c, actorId,
          seen.opened.length ? this.linksForModel(seen.opened, seen.snaps, items) : null);
        inputTokens += res.input; outputTokens += res.output;
        model = res.model;
        if (res.parsed) {
          modelAnswered = true;
          modelSees = seesImages(res.model);
          modelSummary = res.parsed.summary;
          modelItems = new Map(res.parsed.items.map((m) => [m.n, m]));
          // роли снимков — только если модель их видела; руками выбранное она не трогает
          if (modelSees) {
            modelKind = res.parsed.kind;
            for (const r of res.parsed.roles) {
              const shot = res.shown[r.shot - 1]?.shot;
              if (!shot || shot.roleBy === 'manual' || shot.role === 'after' || shot.role === r.role) continue;
              for (const it of items) it.before = it.before.filter((s) => s !== shot);
              looseBefore = looseBefore.filter((s) => s !== shot);
              examples = examples.filter((s) => s !== shot);
              others = others.filter((s) => s !== shot);
              shot.role = r.role;
              shot.roleBy = 'model';
              if (r.role === 'before') looseBefore.push(shot);
              else if (r.role === 'example') examples.push(shot);
              else others.push(shot);
            }
          } else if (res.parsed.kind) {
            // тип задачи можно понять и по тексту, без картинок
            modelKind = res.parsed.kind;
          }
          // модель разложила снимки «без привязки» — переносим их к пунктам
          const take = (loose: Shot[], nums: number[], side: 'before' | 'after') => {
            const picked = nums.map((n) => res.shown[n - 1]).filter((s) => s && s.shot.role === side && loose.includes(s.shot)).map((s) => s.shot);
            return { picked, rest: loose.filter((s) => !picked.includes(s)) };
          };
          for (const it of items) {
            const m = modelItems.get(it.n);
            if (!m) continue;
            const pb = take(looseBefore, m.beforeShots, 'before');
            it.before = [...it.before, ...pb.picked]; looseBefore = pb.rest;
            const pa = take(looseAfter, m.afterShots, 'after');
            it.after = [...it.after, ...pa.picked]; looseAfter = pa.rest;
          }
        } else {
          notes.push('ИИ ответил непонятно — пункты отмечены «проверьте глазами».');
        }
      }
      const beforeCount = looseBefore.length + items.reduce((n, it) => n + it.before.length, 0);
      const kind: CheckKind = modelKind ?? kindByRules(items, beforeCount);

      // 5. Вердикты — за кодом
      const hasAfterOther = (!!afterText.trim() && !bare) || looseAfter.length > 0 || live;
      const shut = seen.results.filter((x) => x.closed);
      for (const it of items) {
        const m = modelItems.get(it.n) ?? null;
        const v = settleVerdict({
          model: m, hasModel: hasModel && modelAnswered, modelSees,
          hasAfterShots: it.after.length > 0, hasAfterOther, kind,
        });
        it.verdict = v.verdict;
        if (m?.unseen && v.verdict !== 'fixed') { it.verdict = 'unclear'; it.unseen = true; }
        // ни одна ссылка не открылась и показать нечего: «не сделано» отсюда не следует
        if (shut.length && !live && !it.after.length && it.verdict !== 'fixed') {
          it.verdict = 'unclear';
          v.reason = `Ссылка не открылась: ${shut[0].closed}. Нужен снимок.`;
        }
        if (v.verdict === 'fixed') it.basis = m?.basis ?? (it.after.length && modelSees ? 'shown' : 'words');
        it.reason = v.reason;
        if (!it.after.length && c.noAfterReason) it.reason = `${v.reason} Снимков «после» нет — исполнитель: «${c.noAfterReason}».`;
        if (!it.change && m && (m.from || m.to)) it.change = { from: m.from, to: m.to };
      }
      if (!hasModel) {
        notes.push(kind === 'functional'
          ? 'ИИ не подключён — отчёт собран без проверки: сверьте пункты с отчётом исполнителя сами. Подключить: Интеграции → ИИ.'
          : 'ИИ не подключён — отчёт собран без проверки: сравните снимки глазами. Подключить: Интеграции → ИИ.');
      } else if (modelAnswered && !modelSees && (beforeAll.length || c.examples.length || afterAll.length)) {
        notes.push(`Модель${model ? ` ${model}` : ''} не умеет смотреть снимки — пункты со снимками проверьте глазами.`);
      }
      if (examples.length) {
        notes.push(`Снимки постановщика (${examples.length}) — образец того, как должно быть, а не исходный вид: показаны отдельно. Ошиблись — поменяйте роль у снимка и пересоберите отчёт.`);
      }

      const s = summarize(items);
      const mode: 'ai' | 'eyes' = (hasModel && modelAnswered) || skipped ? 'ai' : 'eyes';
      // #5753, п. 7: ИИ не ответил или лимит закончился — одной строкой, сдаче это не мешает
      const aiFail = mode === 'ai' ? null
        : (await this.ai.limitExhausted(tenantId).catch(() => false)) ? 'лимит ИИ закончился'
          : hasModel ? 'ИИ не ответил' : null;
      // #4748: «было» есть, «стало» нет вовсе — так и говорим, а не «ошибок не нашли»
      const afterGap = afterReasonNeeded(c) && !afterAll.length && !live;
      if (afterGap) {
        notes.unshift(c.noAfterReason
          ? `Снимков «после» нет. Исполнитель объяснил: «${c.noAfterReason}».`
          : 'Снимков «после» нет, и исполнитель не объяснил почему.');
      }
      const message = afterGap ? noAfterMessage(c.noAfterReason, s.notFixed) : resultMessage(s, mode, kind);
      await this.repo.finish(tenantId, reportId, {
        items,
        summary: {
          ...s, kind, ...(aiFail ? { aiFail } : {}), headline: headline(s, kind), message, itemsSource: source,
          loose: { before: looseBefore, after: looseAfter }, examples, others, notes, modelSummary,
          ...(seen.results.length || c.links.skipped.length ? { links: seen.results, linksSkipped: c.links.skipped } : {}),
          afterMessages: c.afterMessages.length, afterDocs: c.afterDocs.map((d) => d.name),
          // отчёт исполнителя словами — в чек-листе приёмки это и есть «стало»
          afterReport: c.afterMessages.slice(-5).map((m) => ({
            author: m.author, at: iso(m.at), body: m.body.replace(/\s+/g, ' ').trim().slice(0, 500),
          })),
        },
        mode, model, inputTokens, outputTokens,
      });
      this.realtime.emitScoped(tenantId, task.project_id, 'task.before_after', { taskId: task.id, reportId, status: 'ready' }, false);
      if (trigger === 'auto' || post) {
        const shots = beforeAll.length + afterAll.length > 0;
        const tab = shots ? ' Снимки рядом — во вкладке «Было/стало».' : '';
        const body = aiFail ? `Автоматической проверки не было: ${aiFail}. Задача сдана как обычно.${tab}`
          : mode === 'eyes' ? `${message}${tab}`
            : chatReport(items, { shots, noAfterReason: c.noAfterReason, opened: live, links: seen.lines });
        await this.postChat(tenantId, task, actorId, body, reportId, post);
        if (trigger === 'auto' && !aiFail) await this.notify(tenantId, task, s, message, c.doers);
      }
    } catch (e) {
      this.log.warn(`отчёт «было/стало» по задаче ${task.id}: ${(e as Error).message}`);
      await this.repo.fail(tenantId, reportId, 'Проверка не удалась — попробуйте ещё раз').catch(() => undefined);
      if (trigger === 'auto') await this.postChat(tenantId, task, actorId, 'Автоматической проверки не было: ИИ не ответил. Задача сдана как обычно.', reportId, false).catch(() => undefined);
      this.realtime.emitScoped(tenantId, task.project_id, 'task.before_after', { taskId: task.id, reportId, status: 'failed' }, false);
    }
  }

  /** Описание без чек-листа и списка → пункты моделью. Не вышло — пойдёт одним пунктом. */
  private async splitByModel(tenantId: string, task: CheckTaskRow, descText: string, actorId: string | null) {
    const prompt = await this.prompts.resolve(tenantId, SPLIT_PROMPT, {}, actorId ?? undefined).catch(() => null);
    const system = prompt?.body ?? SPLIT_FALLBACK;
    const user = JSON.stringify({ название: task.title, описание: descText.slice(0, 4000) });
    try {
      const res = await this.ai.generateWithModel(tenantId, system, user, BEFORE_AFTER_FEATURE, {
        promptVersionId: prompt?.versionId ?? null, model: prompt?.model ?? null,
        params: { max_tokens: 600, ...(prompt?.params ?? {}) },
      });
      return { items: res.degraded ? [] : parseSplit(res.text), input: Math.ceil((system.length + user.length) / 4), output: Math.ceil(res.text.length / 4) };
    } catch (e) {
      this.log.warn(`пункты задачи ${task.id}: ${(e as Error).message}`);
      return { items: [] as string[], input: 0, output: 0 };
    }
  }

  /** Отчёт исполнителя словами: его сообщения и текст документов «стало». */
  private async afterText(tenantId: string, c: Collected, items: CheckItem[]): Promise<string> {
    const words = items.map((i) => `${i.title} ${i.detail ?? ''}`);
    const parts: string[] = c.afterMessages.slice(-15).map((m) => `${m.author ?? '—'}: ${m.body.replace(/\s+/g, ' ').slice(0, 600)}`);
    const read = async (d: Collected['afterDocs'][number]): Promise<string> => {
      if (d.size > 15 * 1024 * 1024) return '';
      try {
        const got = await this.bytes(tenantId, d.fileId, 15 * 1024 * 1024);
        return got ? (await extractText(got.buf, d.name, d.mime))?.text?.trim() ?? '' : '';
      } catch (e) {
        this.log.debug?.(`документ ${d.name}: ${(e as Error).message}`);
        return '';
      }
    };
    for (const d of c.afterDocs.slice(-3)) {
      const text = await read(d);
      if (!text) continue;
      const part = relevantText(text, words, DOC_CHARS);
      parts.push(`Документ исполнителя «${d.name}»${part.partial ? ' (показана часть)' : ''}: ${part.text}`);
      // тот же документ от постановщика — исходный вид: говорим, что в нём поменялось
      const was = c.beforeDocs.find((x) => x.name === d.name) ?? (c.beforeDocs.length === 1 && c.afterDocs.length === 1 ? c.beforeDocs[0] : null);
      const diff = was ? textDiff(await read(was), text, 25) : null;
      if (diff) parts.push(`Отличия от файла постановщика «${was!.name}»: пропало — ${diff.removed.join(' | ') || 'ничего'}; появилось — ${diff.added.join(' | ') || 'ничего'}`);
    }
    return parts.join('\n');
  }

  /**
   * Вопрос модели: пункты, подписанные снимки и отчёт исполнителя.
   *
   * Снимки идут парами по пунктам — сначала «было», потом «стало», — затем без
   * привязки. Каждый подписан тем же номером, что и в запросе: иначе модель не скажет,
   * какой из десяти снимков свежий и к чему он. Образцы постановщика идут последними
   * (side=example): модель может назвать их «было», а «было» — образцом.
   */
  private async askModel(
    tenantId: string, task: CheckTaskRow, items: CheckItem[], looseBefore: Shot[], looseAfter: Shot[],
    examples: Shot[], afterText: string, c: Collected, actorId: string | null, links: unknown[] | null,
  ) {
    type Side = 'before' | 'after' | 'example';
    const order: { shot: Shot; side: Side; item: number | null }[] = [];
    const seen = new Set<string>();
    const add = (shot: Shot, side: Side, item: number | null) => {
      if (seen.has(`${side}:${shot.fileId}`)) return;
      seen.add(`${side}:${shot.fileId}`);
      order.push({ shot, side, item });
    };
    for (const it of items) {
      for (const s of it.before) add(s, 'before', it.n);
      for (const s of it.after) add(s, 'after', it.n);
    }
    // снимки «сейчас» важнее исходных: места в запросе — на десять, исходный вид ещё и в тексте (changed)
    const own = (s: Shot) => s.origin !== 'page';
    for (const s of looseBefore.filter(own)) add(s, 'before', null);
    for (const s of looseAfter) add(s, 'after', null);
    for (const s of looseBefore.filter((x) => !own(x) && !/телефон/.test(x.caption ?? ''))) add(s, 'before', null);
    for (const s of examples) add(s, 'example', null);

    const images: { mime: string; base64: string }[] = [];
    const shown: { shot: Shot; side: Side; item: number | null }[] = [];
    const notShown: string[] = [];
    for (const o of order) {
      if (images.length >= MAX_IMAGES) { notShown.push(`${o.shot.name} (лишний — показали ${MAX_IMAGES})`); continue; }
      if ((c.sizes.get(o.shot.fileId) ?? 0) > MAX_IMAGE_BYTES) { notShown.push(`${o.shot.name} (слишком большой)`); continue; }
      const got = await this.bytes(tenantId, o.shot.fileId, MAX_IMAGE_BYTES).catch(() => null);
      if (!got) { notShown.push(`${o.shot.name} (не удалось скачать)`); continue; }
      images.push({ mime: got.mime, base64: got.buf.toString('base64') });
      shown.push(o);
    }

    const payload = {
      задача: { название: task.title, описание: c.descText.slice(0, 2500) },
      items: items.map((it) => ({
        n: it.n, title: it.title, detail: it.detail, checklist_done: it.done,
        change_from_text: it.change,
        before_shots: shown.map((s, i) => (s.side === 'before' && s.item === it.n ? i + 1 : 0)).filter(Boolean),
        after_shots: shown.map((s, i) => (s.side === 'after' && s.item === it.n ? i + 1 : 0)).filter(Boolean),
      })),
      shots: shown.map((s, i) => ({
        номер: i + 1, side: s.side, item: s.item, имя: s.shot.name, кто: s.shot.by ?? '—', когда: s.shot.at,
        подпись: s.shot.caption ?? null, страница: s.shot.url ?? null,
        ...(s.shot.roleBy === 'manual' ? { role_fixed: true } : {}),
      })),
      after_text: afterText.slice(0, 16_000) || null,
      ...(links ? { links } : {}),
      // модель должна знать, чего она НЕ видела: иначе решит, что видела всё
      не_показано: notShown,
    };
    const prompt = await this.prompts.resolve(tenantId, CHECK_PROMPT, {}, actorId ?? undefined).catch(() => null);
    const system = `${prompt?.body ?? CHECK_FALLBACK}\n${BASIS_RULE}${links ? `\n${LINKS_RULE}` : ''}`;
    const user = JSON.stringify(payload, null, 1);
    try {
      const res = await this.ai.generateWithModel(tenantId, system, user, links ? LINK_CHECK_FEATURE : BEFORE_AFTER_FEATURE, {
        images, promptVersionId: prompt?.versionId ?? null, model: prompt?.model ?? null,
        params: { max_tokens: 3000, ...(prompt?.params ?? {}) },
      });
      return {
        // роль — только снимку постановщика и только если её не задал человек
        parsed: res.degraded ? null : parseCheck(res.text, items.length, shown.length,
          (n) => shown[n - 1]?.side !== 'after' && shown[n - 1]?.shot.roleBy !== 'manual'),
        model: res.model, shown,
        input: Math.ceil((system.length + user.length) / 4), output: Math.ceil(res.text.length / 4),
      };
    } catch (e) {
      this.log.warn(`проверка «было/стало» задачи ${task.id}: ${(e as Error).message}`);
      return { parsed: null, model: null, shown, input: 0, output: 0 };
    }
  }

  /**
   * Итог автопроверки: сообщение помощника в обсуждение, постановщику — в ящик и
   * push; исполнителю — когда нашли ошибки (успеть исправить до того, как постановщик
   * посмотрит) или по пунктам нет результата (приложить). «Ошибки» — только про
   * невнесённые пункты: нехватку материалов так не называем.
   */
  private async notify(
    tenantId: string, task: CheckTaskRow, s: ReturnType<typeof summarize>, message: string, doers: string[],
  ): Promise<void> {
    const path = `/projects/${task.project_id}/task/${task.id}/check`;
    const title = `Проверка от ИИ: ${task.title}`.slice(0, 120);
    if (task.created_by) {
      await this.push.personal({ tenantId, userId: String(task.created_by), eventKey: 'task.before_after', title, body: message, path });
    }
    if (hasProblems(s) || needsResult(s)) {
      const hint = hasProblems(s)
        ? 'Исправьте до того, как постановщик посмотрит.'
        : 'Приложите, как стало, — скрин или ссылку по пунктам без результата.';
      for (const d of doers) {
        if (task.created_by && String(d) === String(task.created_by)) continue;
        await this.push.personal({
          tenantId, userId: String(d), eventKey: 'task.before_after', title,
          body: `${message} ${hint}`, path,
        });
      }
    }
  }

  /** Итог в обсуждение задачи: новая сдача — новое сообщение, «Проверить ещё раз» обновляет прежнее. */
  private async postChat(tenantId: string, task: CheckTaskRow, actorId: string | null, body: string, reportId: string, update: boolean): Promise<void> {
    const author = actorId ?? task.created_by;
    if (!author) return;
    let id: string | null = null;
    try {
      if (update) id = await this.repo.updateCheckComment(tenantId, task.id, body, reportId);
      id ??= await this.repo.aiComment(tenantId, task.id, author, body, reportId);
    } catch (e) {
      this.log.warn(`сообщение в задачу ${task.id}: ${(e as Error).message}`);
    }
    if (id) this.realtime.emitScoped(tenantId, task.project_id, 'task.comment_added', { taskId: task.id, commentId: id, authorId: author }, false);
  }

  // ───────────── служебное ─────────────

  private async bytes(tenantId: string, fileId: string, max: number): Promise<{ buf: Buffer; mime: string } | null> {
    const { file, stream } = await this.files.getForDownload(tenantId, fileId);
    if (Number(file.size_bytes) > max) { stream.destroy?.(); return null; }
    const chunks: Buffer[] = [];
    for await (const ch of stream) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    return chunks.length ? { buf: Buffer.concat(chunks), mime: String(file.content_type) } : null;
  }

  /** Лимит частоты: человек — в окне часа, компания — за сутки по таблице отчётов. */
  private async checkRate(tenantId: string, userId: string): Promise<void> {
    const now = Date.now();
    const key = `${tenantId}:${userId}`;
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= PER_USER_HOUR) {
      throw new AppException('RATE_LIMITED', `Слишком часто: не больше ${PER_USER_HOUR} проверок в час. Попробуйте позже.`);
    }
    if ((await this.repo.countToday(tenantId)) >= PER_TENANT_DAY) {
      throw new AppException('RATE_LIMITED', 'Дневной лимит проверок «было/стало» в компании исчерпан. Попробуйте завтра.');
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) this.hits.clear(); // память не растёт бесконечно
  }
}
