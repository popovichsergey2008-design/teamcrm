import { Injectable, Logger, Optional } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { PdfRenderer } from '../reports/pdf.renderer';
import { ChatsRepository } from '../chats/chats.repository';
import { RealtimeService } from '../realtime/realtime.service';
import { CalendarSeriesService } from '../calendar/calendar-series.service';
import { PushService } from '../notifications/push.service';
import { TelegramMirror } from '../notifications/telegram-mirror.service';
import { NotificationsRepository } from '../notifications/notifications.repository';
import { SprintsService, SpaceRow, Viewer } from './sprints.service';
import { plural } from './sprint-rules';
import { zonedToUtc } from '../tasks/recurrence';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Адрес страницы спринтов: вкладка и спринт — в параметрах (ссылки из уведомлений, PDF, бота). */
export const sprintPath = (sprintId: string, tab: 'planning' | 'board' | 'results' = 'board', full = false) =>
  `/projects/${full ? 'scrum' : 'sprints'}?sprint=${sprintId}&tab=${tab}`;

/**
 * Итоги и связь спринтов с остальным QEVO (#5079): PDF «Итоги спринтов» в стиле отчёта
 * «Эта неделя», «Отправить в чат команды», встречи спринта в Календаре (п. 10, 12.1) и
 * уведомления (п. 8) — теми же каналами, что и остальное: колокольчик и push, Telegram, почта.
 */
@Injectable()
export class SprintsReportService {
  private readonly log = new Logger('SprintsReport');
  constructor(
    private readonly db: DbService,
    private readonly sprints: SprintsService,
    private readonly chats: ChatsRepository,
    @Optional() private readonly pdfRenderer?: PdfRenderer,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly series?: CalendarSeriesService,
    @Optional() private readonly push?: PushService,
    @Optional() private readonly tg?: TelegramMirror,
    @Optional() private readonly mail?: NotificationsRepository,
  ) {}

  private base(): string { return (process.env.APP_BASE_URL ?? process.env.FRONTEND_URL ?? 'https://app.qevo.one').replace(/\/+$/, ''); }

  /** Кто в спринте: участники проекта(ов) и исполнители задач спринта. */
  async people(space: SpaceRow, sprintId: string): Promise<{ id: string; name: string; email: string }[]> {
    const pids = await this.sprints.projectIdsOf(space);
    return this.db.many(
      `SELECT DISTINCT u.id::text, u.full_name AS name, u.email FROM users u
        WHERE u.tenant_id = $1 AND u.is_active AND NOT u.is_service AND (
          u.id IN (SELECT pm.user_id FROM project_members pm WHERE pm.project_id = ANY($2::bigint[]))
          OR u.id IN (SELECT p.owner_user_id FROM projects p WHERE p.id = ANY($2::bigint[]))
          OR u.id IN (SELECT t.assignee_id FROM tasks t WHERE t.sprint_id = $3 AND t.deleted_at IS NULL))`,
      [space.tenant_id, pids, sprintId]);
  }

  /**
   * Уведомление о спринте одному человеку: колокольчик и push, Telegram с кнопками, письмо.
   * Повод — один раз (sprint_notify_log); выключается в настройках уведомлений («sprint»).
   */
  async notify(tenantId: string, sprintId: string, user: { id: string; email: string }, kind: string, n: { title: string; body: string; path: string; buttons?: { text: string; path: string }[] }) {
    const fresh = await this.db.one(`INSERT INTO sprint_notify_log (sprint_id, user_id, kind) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING kind`, [sprintId, user.id, kind]);
    if (!fresh) return false;
    const off = await this.db.one<{ enabled: boolean }>(
      `SELECT enabled FROM notification_prefs WHERE tenant_id = $1 AND user_id = $2 AND event_key = 'sprint'`, [tenantId, user.id]).catch(() => null);
    if (off && off.enabled === false) return false;
    if (kind.startsWith('standup')) await this.clearStandups(tenantId, user.id);
    await this.push?.personal({ tenantId, userId: user.id, eventKey: 'sprint', title: n.title, body: n.body, path: n.path, push: true, toast: true, details: n.buttons?.length ? { links: n.buttons } : null }).catch(() => undefined);
    const keyboard = (n.buttons ?? []).map((b) => ({ text: b.text, url: `${this.base()}${b.path}` }));
    const tgSent = await this.tg?.pushButtons(tenantId, user.id, `${n.title}\n${n.body}`, keyboard.length ? [keyboard] : []).catch(() => false) ?? false;
    if (this.mail && user.email) {
      const links = (n.buttons ?? [{ text: 'Открыть', path: n.path }]).map((b) => `<a href="${esc(this.base() + b.path)}" style="display:inline-block;margin:4px 6px 0 0;padding:8px 14px;border-radius:8px;background:#1677c8;color:#fff;text-decoration:none">${esc(b.text)}</a>`).join('');
      await this.mail.enqueue({
        tenantId, userId: user.id, toEmail: user.email, subject: n.title.slice(0, 200),
        text: `${n.title}\n\n${n.body}\n\n${this.base()}${n.path}`,
        html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937"><p><b>${esc(n.title)}</b></p><p style="white-space:pre-line">${esc(n.body)}</p>${links}</div>`,
        eventKey: 'sprint', dedupKey: `sprint:${kind}:${sprintId}:${user.id}`, telegramDone: tgSent,
      }).catch(() => undefined);
    }
    return true;
  }

  /** #5746: во «Входящих» — один свежий черновик стендапа: прежние (и отправленный) уходят в «Готово». */
  async clearStandups(tenantId: string, userId: string) {
    await this.db.query(
      `UPDATE notification_inbox SET done_at = now(), read_at = COALESCE(read_at, now())
        WHERE tenant_id = $1 AND user_id = $2 AND event_key = 'sprint' AND path LIKE '%standup=%' AND done_at IS NULL`, [tenantId, userId]).catch(() => undefined);
  }

  /** После завершения — «Итоги Спринта 48» с кнопкой «Открыть отчёт» (п. 8). */
  async afterClose(v: Viewer, sprintId: string) {
    const { sprint, space } = await this.sprints.sprint(v, sprintId);
    const s = (sprint.summary ?? {}) as Record<string, number>;
    const next = await this.db.one<{ name: string }>(`SELECT name FROM sprints WHERE space_id = $1 AND starts_on > $2::date ORDER BY starts_on LIMIT 1`, [space.id, sprint.ends_on]);
    const body = [`Сделано ${s.done ?? 0} из ${s.total ?? 0}`, s.movedNext ? `${s.movedNext} ${plural(s.movedNext, 'перенесена', 'перенесены', 'перенесено')}${next ? ` в ${next.name}` : ''}` : null, sprint.retro ? 'выводы готовы' : null].filter(Boolean).join(' · ');
    for (const u of await this.people(space, sprintId)) {
      await this.notify(v.tenantId, sprintId, u, 'closed', {
        title: `Итоги ${sprint.name.replace(/^Спринт/, 'Спринта')}`, body, path: sprintPath(sprintId, 'results', space.scrum || space.kind === 'team'),
        buttons: [{ text: 'Открыть отчёт', path: sprintPath(sprintId, 'results', space.scrum || space.kind === 'team') }],
      });
    }
  }

  // ── PDF и чат (п. 7) ──

  private async model(v: Viewer, sprintId: string) {
    const { space } = await this.sprints.sprint(v, sprintId);
    const unit = space.scrum && space.estimate_mode !== 'none' ? 'points' : 'tasks';
    const r = await this.sprints.results(v, String(space.id), unit);
    const company = await this.db.one<{ name: string }>(`SELECT name FROM tenants WHERE id = $1`, [v.tenantId]);
    return { r, space, unit, company: company?.name ?? 'QEVO', title: space.kind === 'team' ? (space.title ?? 'Команда') : (space.project_name ?? 'Проект') };
  }

  async pdf(v: Viewer, sprintId: string): Promise<{ buffer: Buffer; name: string }> {
    if (!this.pdfRenderer) throw AppException.validation('PDF сейчас недоступен');
    const { r, unit, company, title, space } = await this.model(v, sprintId);
    const max = Math.max(1, ...r.bars.map((b) => Math.max(b.done, b.planned)));
    const bars = r.bars.map((b) => {
      const h = Math.round((b.done / max) * 120);
      return `<div class="bar"><div class="col" style="height:${h}px;background:${b === r.bars[r.bars.length - 1] ? '#3fb950' : '#1677c8'}"></div><div class="n">${esc(b.number)}</div><div class="v">${b.done}/${b.planned}</div></div>`;
    }).join('');
    const kpi = (v1: string, l: string) => `<div class="kpi"><div class="kpi-v">${esc(v1)}</div><div class="kpi-l">${esc(l)}</div></div>`;
    const last = r.last;
    const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Итоги спринтов · ${esc(title)}</title><style>
@page { size: A4; } * { box-sizing: border-box; } body { margin: 0; font-family: 'Inter','DejaVu Sans',sans-serif; color: #1f2937; font-size: 9.5pt; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.cover { border-radius: 14px; padding: 22px 24px; color: #fff; background: linear-gradient(120deg, #0b3b4a 0%, #1677c8 48%, #22a3d6 100%); }
.cover h1 { margin: 10px 0 2px; font-size: 22pt; } .cover .p { font-size: 12pt; opacity: .95; } .brand { font-size: 7.5pt; letter-spacing: .14em; opacity: .75; }
.kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 14px; } .kpi { border: 1px solid #e5e7eb; border-radius: 11px; padding: 10px 12px; }
.kpi-v { font-size: 18pt; font-weight: 800; color: #111827; } .kpi-l { font-size: 8pt; color: #6b7280; }
h2 { font-size: 13pt; margin: 18px 0 8px; } .bars { display: flex; align-items: flex-end; gap: 18px; height: 170px; padding: 8px 4px; border: 1px solid #e5e7eb; border-radius: 11px; }
.bar { flex: 1; text-align: center; } .col { width: 60%; margin: 0 auto; border-radius: 6px 6px 0 0; } .n { color: #6b7280; font-size: 8pt; margin-top: 4px; } .v { font-weight: 700; }
.box { border: 1px solid #e5e7eb; border-radius: 11px; padding: 10px 14px; margin-top: 8px; } .dim { color: #6b7280; }
</style></head><body>
<div class="cover"><div class="brand">QEVO · ${esc(company)}</div><h1>Итоги спринтов${space.scrum ? ' · Scrum' : ''}</h1><div class="p">${esc(title)}${last ? ` · ${esc(last.name)}` : ''}</div></div>
<div class="kpis">
${last ? kpi(`${last.done} из ${last.total}`, `${last.name}${last.total ? ` · ${Math.round((last.done / last.total) * 100)}%` : ''}`) : kpi('—', 'спринтов ещё не было')}
${kpi(r.avg != null ? String(r.avg).replace('.', ',') : '—', `${unit === 'points' ? 'средняя скорость команды (очки)' : 'средний темп'} за 5 спринтов`)}
${unit === 'points' ? kpi(`${r.goals.reached} из ${r.goals.total}`, 'целей спринта достигнуто') : kpi(r.onTime ? `${r.onTime.ok} из ${r.onTime.all}` : '—', 'в срок')}
${unit === 'points' ? kpi(String(last?.impediments ?? 0), `препятствий со стендапов${last && last.impediments && last.impediments === last.impedimentsResolved ? ', все сняты' : ''}`) : kpi(r.avgWaitDays != null ? `${String(r.avgWaitDays).replace('.', ',')} дня` : '—', 'среднее ожидание проверки')}
</div>
<h2>Сделано / запланировано по спринтам${unit === 'points' ? ', очки' : ''}</h2>
<div class="bars">${bars || '<span class="dim">Завершённых спринтов пока нет.</span>'}</div>
${r.advice ? `<p class="dim">Совет QEVO: ${esc(r.advice)}</p>` : ''}
${last?.retro ? `<h2>Выводы ${esc(last.name)}</h2><div class="box"><b>Что помогло:</b> ${esc(last.retro.helped)}<br><b>Что мешало:</b> ${esc(last.retro.hindered)}<br><b>Что меняем:</b> ${esc(last.retro.change)}</div>` : ''}
${last?.reviewNotes ? `<h2>Обзор спринта</h2><div class="box" style="white-space:pre-line">${esc(last.reviewNotes)}</div>` : ''}
</body></html>`;
    const buffer = await this.pdfRenderer.render(html, `${company} · Итоги спринтов · ${title}`);
    return { buffer, name: `Итоги спринтов — ${title}.pdf` };
  }

  /** «Отправить в чат команды»: короткая сводка в чат проекта от QEVO Bot. */
  async sendToChat(v: Viewer, sprintId: string) {
    const { r, space, unit, title } = await this.model(v, sprintId);
    if (space.kind !== 'project' || !space.project_id) throw AppException.validation('У команды нет общего чата — отправьте PDF в нужный чат');
    const chat = await this.chats.ensureProjectChat(v.tenantId, String(space.project_id));
    const u = unit === 'points' ? 'очков' : 'задач';
    const last = r.last;
    const body = [
      `📊 Итоги спринтов · ${title}`,
      last ? `${last.name}: сделано ${last.done} из ${last.total} ${u}.` : 'Завершённых спринтов пока нет.',
      r.avg != null ? `${unit === 'points' ? 'Средняя скорость команды (очки)' : 'Средний темп'} за 5 спринтов: ${String(r.avg).replace('.', ',')}.` : null,
      last?.retro?.change ? `Что меняем: ${last.retro.change}` : null,
      r.advice ? `Совет QEVO: ${r.advice}` : null,
      `Отчёт: ${this.base()}${sprintPath(sprintId, 'results', space.scrum)}`,
    ].filter(Boolean).join('\n');
    const message = await this.chats.addMessage({ tenantId: v.tenantId, chatId: String(chat.id), authorId: v.userId, body, fileId: null, isAi: true });
    const to = await this.chats.teamIds(v.tenantId);
    this.realtime?.emitToUsers(v.tenantId, to, 'chat.message', { chatId: String(chat.id), message });
    return { chatId: String(chat.id) };
  }

  // ── встречи спринта (п. 10, 12.1) ──

  /**
   * «Встречи спринта»: повторяющиеся «Планирование спринта» (день старта) и «Обзор и ретро»
   * (последний день) для всей команды проекта. В режиме Scrum — ещё ежедневный стендап.
   */
  async createMeetings(v: Viewer, spaceId: string) {
    if (!this.series) throw AppException.validation('Календарь сейчас недоступен');
    const space = await this.sprints.space(v, spaceId);
    const cur = await this.sprints.currentSprint(space);
    if (!cur) throw AppException.validation('Сначала создайте спринт');
    const people = (await this.people(space, cur.id)).map((p) => p.id);
    const freq = space.duration_weeks === 2 ? 'biweekly' : 'weekly';
    // #5495 п. 12: время в настройках спринта — по поясу того, кто создаёт встречи (было жёстко по Москве)
    const tz = (await this.db.one<{ timezone: string | null }>(`SELECT timezone FROM users WHERE id = $1`, [v.userId]))?.timezone || 'Europe/Moscow';
    const at = (d: string, hm: string, minutes: number) => {
      const [y, mo, da] = d.split('-').map(Number);
      const s = zonedToUtc(y, mo, da, hm, tz);
      return { startsAt: s.toISOString(), endsAt: new Date(s.getTime() + minutes * 60_000).toISOString() };
    };
    const title = space.kind === 'team' ? space.title : space.project_name;
    const made: string[] = [];
    const mk = async (name: string, d: string, hm: string, minutes: number, f: string) => {
      await this.series!.create(v.tenantId, { userId: v.userId, role: v.role } as never, {
        title: `${name}${title ? ` · ${title}` : ''}`, ...at(d, hm, minutes), participantIds: people,
        description: `Встреча спринта (QEVO). Страница спринта: ${this.base()}${sprintPath(cur.id, 'planning', space.scrum)}`,
        repeat: { freq: f as never, until: null, count: f === 'weekdays' ? 60 : 26 },
      } as never);
      made.push(name);
    };
    await mk('Планирование спринта', cur.starts_on, space.start_time || '10:00', 60, freq);
    // обзор и ретро — одна встреча: начало из «Обзора», конец — час после начала «Ретро»
    const mins = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + (m || 0); };
    const review = space.scrum ? (space.review_time || '15:00') : '16:00';
    const span = space.scrum && space.retro_enabled && space.retro_time ? mins(space.retro_time) + 60 - mins(review) : 60;
    await mk('Обзор и ретро', cur.ends_on, review, span >= 60 && span <= 240 ? span : 60, freq);
    if (space.scrum && space.standup_enabled) await mk('Ежедневный стендап', cur.starts_on, space.standup_time || '10:00', 15, 'weekdays');
    return { created: made };
  }
}
