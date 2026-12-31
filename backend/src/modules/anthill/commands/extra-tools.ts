import { companyReferralLive } from '../../billing/company-referral';
import { hubItemVisibleSql } from '../../../common/access/project-visibility';
import { AppException } from '../../../common/http/app-exception';
import { serverIsEn } from '../../../common/time/human';
import { DbService } from '../../../database/db.service';
import { AccountService } from '../../account/account.service';
import { BillingService } from '../../billing/billing.service';
import { BookingService } from '../../booking/booking.service';
import { CalendarService } from '../../calendar/calendar.service';
import { DecisionQueueService } from '../../decision-queue/decision-queue.service';
import { AiSettingsService } from '../../ai/ai-settings.service';
import { FocusDayService } from '../../focus/focus-day.service';
import { FocusSessionService } from '../../focus/focus-session.service';
import { PulseService } from '../../radar/pulse.service';
import { GuestLinksService } from '../../media/guest-links.service';
import { PresenceService } from '../../presence/presence.service';
import { ProactiveService } from '../../proactive/proactive.service';
import { InvitesService } from '../../team/invites.service';
import { KnowledgeService } from '../../knowledge/knowledge.service';
import { SearchService } from '../../search/search.service';
import { Source } from '../anthill.repository';
import { NextButton } from '../next-steps';
import { ToolDef } from '../tools';
import { assigneeOwesSql, personalDeadlineSql } from '../../tasks/responsibility';
import { USD_PRICE } from '../../billing/billing-rules';
import { firstSteps } from './first-steps';
import { personMatches } from './nav-rules';
import { taskLink } from './work-report';

/** #5219: партнёрская программа — отдельно от акции для коллег; условия из 13_partnerskaya_programma.md. */
export const PARTNER_NOTE = 'Партнёрская программа — отдельно: партнёру 20 % с оплат приведённых компаний в течение года, 30 % — блогеру или каналу, который бесплатно размещает рекламу QEVO. Отдельной ставки за 10 компаний нет. Условия — qevo.one/partners/.';

/** #5755: месяц за приведённую компанию — условия словами и счётчик. */
export const COMPANY_NOTE = 'Приведите в QEVO другую компанию и получите 1 месяц бесплатно после её первой оплаты; за каждую следующую — ещё месяц. Компания получает своё отдельное пространство. Не засчитываются ваши сотрудники, второе пространство той же компании и компании, которые уже работали в QEVO. За одну компанию — что-то одно: месяц или 20 % партнёру.';
const boss = (role: string) => role === 'owner' || role === 'manager';
const companyLine = (c: { registered: number; paid: number; granted: number }) => `По вашей ссылке зарегистрировалось компаний: ${c.registered}, оплатило: ${c.paid}, начислено месяцев: ${c.granted}.`;

export interface ExtraDeps {
  db: DbService;
  decisions: DecisionQueueService;
  proactive: ProactiveService;
  calendar: CalendarService;
  billing?: BillingService;
  account?: AccountService;
  invites?: InvitesService;
  booking?: BookingService;
  guests?: GuestLinksService;
  focus?: FocusDayService;
  presence?: PresenceService;
  knowledge?: KnowledgeService;
  search?: SearchService;
  /** #5239: фокус-таймер, плановая дата проекта, расход ИИ */
  focusSessions?: FocusSessionService;
  pulse?: PulseService;
  aiSettings?: AiSettingsService;
}

const plural = (n: number, one: string, few: string, many: string) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  return b === 1 ? one : b >= 2 && b <= 4 ? few : many;
};
const dateRu = (d: Date | string | null | undefined, tz: string) => (d ? new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: 'numeric', month: 'long' }).format(new Date(d)) : '');
const timeRu = (d: Date | string, tz: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(d));
const days = (since: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000));
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Полночь и конец дня в поясе человека — моментами UTC. */
function dayBounds(now: Date, tz: string): { from: Date; to: Date } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (k: string) => Number(parts.find((x) => x.type === k)?.value);
  const guess = Date.UTC(get('year'), get('month') - 1, get('day'));
  const shown = new Date(new Date(guess).toLocaleString('en-US', { timeZone: tz }));
  const utc = new Date(new Date(guess).toLocaleString('en-US', { timeZone: 'UTC' }));
  const from = guess - (shown.getTime() - utc.getTime());
  return { from: new Date(from), to: new Date(from + 86_400_000 - 1) };
}

/**
 * #5118, волна 1, п. 2: инструменты для разделов, у которых их не было, — «Входящие»
 * (ждут решения), «Тариф», «Рефералка», запись по ссылке, приглашение, тихие часы,
 * гостевая ссылка. Считают теми же сервисами, что и страницы: цифры совпадают.
 * Волна 2: п. 3 — кнопки действий прямо в ответе (`direct`, без модели), п. 4 — подсказки
 * AI-агента в том же ответе, п. 6 — «Мой день» одной карточкой.
 */
export function buildExtraTools(d: ExtraDeps): ToolDef[] {
  /** Проект по названию — теми же правами, что поиск приложения. */
  const projectByName = async (ctx: { tenantId: string; user: { userId: string; role: string } }, name: string): Promise<{ id: string; name: string } | null> => {
    if (!d.search || !name.trim()) return null;
    const r = await d.search.all(ctx.tenantId, ctx.user.userId, ctx.user.role, name.trim(), { type: 'projects' }).catch(() => null);
    const p = (r?.projects as { id: string; name: string }[] | undefined)?.[0];
    return p ? { id: String(p.id), name: p.name } : null;
  };


  /** #5239: задача по «#123», номеру или словам — для фокуса по просьбе. */
  const taskByText = async (ctx: { tenantId: string; user: { userId: string; role: string } }, text: string): Promise<{ id: string; title: string } | null> => {
    const q = text.trim();
    if (!q) return null;
    const num = /^#?(\d{1,9})$/.exec(q);
    if (num) {
      const t = await d.db.one<{ id: string; title: string }>(`SELECT id::text, title FROM tasks WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`, [ctx.tenantId, num[1]]);
      return t ?? null;
    }
    if (!d.search) return null;
    const r = await d.search.all(ctx.tenantId, ctx.user.userId, ctx.user.role, q, { type: 'tasks' }).catch(() => null);
    const t = (r?.tasks as { id: string; title: string }[] | undefined)?.[0];
    return t ? { id: String(t.id), title: t.title } : null;
  };
  /** «20 декабря», «20.12», «2026-12-20» → ГГГГ-ММ-ДД (прошедшая дата этого года — на следующий). */
  const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
  const isoDate = (raw: unknown, tz: string): string | null => {
    const v = String(raw ?? '').trim().toLowerCase();
    if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    const [y] = today.split('-').map(Number);
    let dd = 0; let mm = 0; let yy = 0;
    const num = /^(\d{1,2})[./ ](\d{1,2})(?:[./ ](\d{2,4}))?$/.exec(v);
    const word = /^(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4}))?/.exec(v);
    if (num) { dd = +num[1]; mm = +num[2]; yy = num[3] ? (+num[3] < 100 ? 2000 + +num[3] : +num[3]) : 0; }
    else if (word) {
      const i = MONTHS.findIndex((m) => word[2].startsWith(m) && (m !== 'ма' || /^ма[йяе]/.test(word[2])));
      if (i < 0) return null;
      dd = +word[1]; mm = i + 1; yy = word[3] ? +word[3] : 0;
    } else return null;
    if (!dd || !mm || mm > 12 || dd > 31) return null;
    let iso = `${yy || y}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    if (!yy && iso < today) iso = `${y + 1}${iso.slice(4)}`;
    return iso;
  };

  const tools: ToolDef[] = [
    {
      name: 'search_knowledge', kind: 'read',
      description: 'Поиск по знаниям компании: файлы и ссылки Инфоцентров проектов (книги, регламенты, ТЗ, прайсы, выгрузки), вложения задач, регламенты. Для вопросов «что в книге/документе сказано про…», «по методике из Инфоцентра», «что в ТЗ». q — вопрос словами; project — название проекта (необязательно).',
      params: { q: 'что ищем, словами', project: 'название проекта (необязательно)' },
      async run(ctx, p) {
        if (!d.knowledge) return { text: 'База знаний недоступна.', sources: [] };
        const q = String(p.q ?? '').trim().slice(0, 300);
        if (!q) return { text: 'Пустой запрос.', sources: [] };
        const proj = p.project ? await projectByName(ctx, String(p.project)) : null;
        const hits = await d.knowledge.memory(ctx.tenantId, q, { userId: ctx.user.userId, role: ctx.user.role }, { types: ['hub', 'file', 'regulation', 'gdoc'], projectId: proj?.id ?? null }, 8);
        if (!hits.length) return { text: `В Инфоцентрах, файлах и регламентах про «${q}» ничего нет${proj ? ` (проект «${proj.name}»)` : ''}. Если материал есть — добавьте его в Инфоцентр проекта: бот прочитает файл и будет отвечать по нему.`, sources: [] };
        const lines = hits.map((h, i) => `[${i + 1}] ${h.typeLabel}${h.projectName ? ` · «${h.projectName}»` : ''}: ${h.title ?? ''}\n${h.content.slice(0, 2700)}`);
        const sources: Source[] = hits.map((h) => ({ kind: 'project' as const, id: `${h.sourceType}:${h.sourceId}`, title: `${h.typeLabel}: ${h.title ?? ''}`.slice(0, 160), url: h.link ? `${ctx.base}${h.link}` : `${ctx.base}/settings/knowledge` }));
        return { text: `Найдено в знаниях компании (${hits.length}):\n${lines.join('\n\n')}`, sources };
      },
    },
    {
      name: 'hub_files', kind: 'read',
      description: 'Файлы и документы Инфоцентра проекта с номерами — чтобы прочитать нужный через read_file. project — название проекта.',
      params: { project: 'название проекта' },
      async run(ctx, p) {
        const proj = await projectByName(ctx, String(p.project ?? ''));
        if (!proj) return { text: 'Проект не найден — назовите его точнее.', sources: [] };
        const rows = await d.db.many<{ id: string; title: string; file_id: string | null; file_name: string | null; url: string | null; size_bytes: string | null; trust: string | null }>(
          `SELECT i.id::text, i.title, i.file_id::text, f.file_name, i.url, f.size_bytes::text, i.trust
             FROM project_hub_items i LEFT JOIN files f ON f.id = i.file_id
            WHERE i.tenant_id = $1 AND i.project_id = $2 AND i.removed_at IS NULL AND (i.kind = 'file' OR i.category = 'doc' OR i.url IS NOT NULL)
              AND ${hubItemVisibleSql('i', '$3')}
            ORDER BY i.section, i.sort_order, i.id DESC LIMIT 60`, [ctx.tenantId, proj.id, ctx.user.userId]);
        if (!rows.length) return { text: `В Инфоцентре проекта «${proj.name}» файлов и документов нет.`, sources: [] };
        const lines = rows.map((r) => (r.trust === 'standard' ? '[эталон] ' : r.trust === 'off' ? '[не использовать: устарел] ' : '') + (r.file_id ? `файл #${r.file_id} ${r.file_name ?? r.title}${r.size_bytes ? ` (${Math.max(1, Math.round(Number(r.size_bytes) / 1024))} КБ)` : ''}` : `ссылка: ${r.title} — ${r.url}`));
        return { text: `Инфоцентр «${proj.name}»:\n${lines.join('\n')}\nФайл читается через read_file по номеру; содержимое файлов также ищется через search_knowledge.`, sources: [{ kind: 'project', id: proj.id, title: `Инфоцентр «${proj.name}»`, url: `${ctx.base}/projects/${proj.id}` }] };
      },
    },
    {
      name: 'waiting_for_me', kind: 'read', direct: true,
      description: 'Что ждёт моего решения: сданные на проверку задачи и согласования (тот же список, что во «Входящих» и «Фокусе дня») и подсказки ИИ-агента. Для «что ждёт меня», «что на проверке».',
      params: {},
      async run(ctx) {
        const v = { tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role };
        const tz = ctx.timezone || 'Europe/Moscow';
        const w = await d.decisions.waiting({ tenantId: ctx.tenantId, userId: ctx.user.userId }, ctx.now);
        const lines: string[] = [];
        const buttons: NextButton[] = [];
        const sources: Source[] = [];
        if (!w.count) lines.push('Проверок и согласований, ждущих вашего решения, нет.');
        else {
          lines.push(`Ждут вашего решения: ${w.count} (${w.reviews} на проверке, ${w.approvals} ${plural(w.approvals, 'согласование', 'согласования', 'согласований')}${w.overdue ? `, ${w.overdue} с прошедшим сроком` : ''}). Самое старое ждёт ${w.oldestDays} ${plural(w.oldestDays, 'день', 'дня', 'дней')}.`);
          for (const i of w.items.slice(0, 10)) {
            const wait = days(i.since, ctx.now);
            const group = `${i.taskId ? `#${i.taskId} ` : ''}${clip(i.title, 70)}`;
            lines.push(`— ${group} — ${i.kind === 'approval' ? 'согласование' : 'на проверке'}${i.assigneeName ? `, ${i.assigneeName}` : ''}${i.projectName ? `, «${i.projectName}»` : ''}, ждёт ${wait} ${plural(wait, 'день', 'дня', 'дней')}${i.deadlineAt ? `, срок ${dateRu(i.deadlineAt, tz)}` : ''}`);
            // п. 3: действия прямо в ответе — тем же разбором, что в «Фокусе дня», с «Отменить»
            buttons.push({ kind: 'act', label: i.kind === 'approval' ? 'Согласовать' : 'Принять', group, do: { type: 'decide', key: i.key, action: 'accept' } });
            buttons.push({ kind: 'act', label: i.kind === 'approval' ? 'Отказать с комментарием' : 'Вернуть с комментарием', group, do: { type: 'decide', key: i.key, action: 'return' } });
            if (i.taskId) buttons.push({ kind: 'act', label: 'Открыть', group, do: { type: 'open', href: `/projects/${i.projectId ?? ''}/task/${i.taskId}` } });
            if (i.taskId) sources.push({ kind: 'task', id: String(i.taskId), title: i.title, url: `${ctx.base}/projects/${i.projectId ?? ''}/task/${i.taskId}` });
          }
          if (w.count > 10) lines.push(`…и ещё ${w.count - 10}. Разбор по одной карточке — в «Фокусе дня».`);
        }
        // п. 4: подсказки AI-агента — в том же ответе, с пометкой «агент»
        const agent = await d.proactive.list(v).catch(() => ({ items: [] as { id: string; title: string; recommend: string | null; actions: { key: string; label: string; primary?: boolean; link?: string }[] }[] }));
        if (agent.items.length) {
          lines.push('', `Агент предлагает (${agent.items.length}):`);
          for (const p of agent.items.slice(0, 5)) {
            const group = `агент · ${clip(p.title, 70)}`;
            lines.push(`— [агент] ${p.title}${p.recommend ? ` — предлагаю ${p.recommend}` : ''}`);
            for (const a of p.actions.filter((x) => !x.link).slice(0, 2)) buttons.push({ kind: 'act', label: a.label, group, do: { type: 'proposal', id: p.id, action: a.key } });
          }
          if (agent.items.length > 5) lines.push(`…и ещё ${agent.items.length - 5} — в разделе «ИИ-агент».`);
        }
        return { text: lines.join('\n'), sources, buttons };
      },
    },
    {
      name: 'my_day_card', kind: 'read', direct: true,
      description: 'Мой день одной карточкой: встречи по часам, 3 главных дела из «Фокуса дня», кто сейчас на месте. Для «мой день», «что сделать первым», «план на сегодня».',
      params: {},
      async run(ctx) {
        const v = { tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role };
        const tz = ctx.timezone || 'Europe/Moscow';
        const { from, to } = dayBounds(ctx.now, tz);
        const lines: string[] = [];
        const buttons: NextButton[] = [];
        const sources: Source[] = [];
        // встречи по часам
        let events: { id: string; title: string; startsAt: string; endsAt: string; allDay: boolean }[] = [];
        try { events = ((await d.calendar.range(ctx.tenantId, ctx.user, from.toISOString(), to.toISOString(), false)) as any).events ?? []; } catch { events = []; }
        events = events.filter((e) => new Date(e.endsAt).getTime() > ctx.now.getTime() - 15 * 60_000).sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime());
        // #5738: первые дни — простые шаги вместо пустой карточки
        if (!events.length) {
          const n = await d.db.one<{ fresh: boolean; mine: number; closed: boolean; mates: number; tg: boolean; task_id: string | null; title: string | null; project_id: string | null; due: Date | null }>(
            `SELECT u.created_at > now() - interval '7 days' AS fresh,
                    (SELECT count(*)::int FROM tasks x JOIN projects p ON p.id = x.project_id WHERE x.tenant_id = $1 AND x.assignee_id = $2 AND x.deleted_at IS NULL AND NOT p.is_demo) AS mine,
                    EXISTS (SELECT 1 FROM tasks x WHERE x.tenant_id = $1 AND x.assignee_id = $2 AND x.closed_at IS NOT NULL AND x.deleted_at IS NULL) AS closed,
                    (SELECT count(*)::int FROM users x JOIN roles r ON r.id = x.role_id WHERE x.tenant_id = $1 AND x.id <> $2 AND x.is_active AND r.code <> 'client') AS mates,
                    EXISTS (SELECT 1 FROM telegram_accounts ta WHERE ta.user_id = $2) AS tg, k.id::text AS task_id, k.title, k.project_id::text, k.deadline_at AS due
               FROM users u LEFT JOIN LATERAL (
                    SELECT x.id, x.title, x.project_id, x.deadline_at FROM tasks x JOIN projects p ON p.id = x.project_id
                     WHERE x.tenant_id = $1 AND x.assignee_id = $2 AND x.closed_at IS NULL AND x.deleted_at IS NULL AND NOT p.is_demo AND p.status <> 'archived'
                     ORDER BY x.deadline_at NULLS LAST, x.id LIMIT 1) k ON TRUE
              WHERE u.tenant_id = $1 AND u.id = $2`, [ctx.tenantId, ctx.user.userId]).catch(() => null);
          if (n?.fresh && n.mine <= 5) {
            const s = firstSteps({
              task: n.task_id ? { id: n.task_id, title: n.title ?? 'задача', projectId: n.project_id ?? '', due: n.due ? dateRu(n.due, tz) : null } : null,
              closedAny: n.closed, colleagues: n.mates, canInvite: ctx.user.role === 'owner' || ctx.user.role === 'manager', telegram: n.tg,
            });
            if (n.task_id) sources.push({ kind: 'task', id: n.task_id, title: n.title ?? '', url: `${ctx.base}/projects/${n.project_id}/task/${n.task_id}` });
            return { text: s.text, sources, buttons: s.buttons };
          }
        }
        lines.push(`План на ${dateRu(ctx.now, tz)}`);
        if (events.length) {
          lines.push('По часам:');
          for (const e of events.slice(0, 8)) {
            lines.push(`— ${e.allDay ? 'весь день' : `${timeRu(e.startsAt, tz)}–${timeRu(e.endsAt, tz)}`} ${e.title}`);
            buttons.push({ kind: 'act', label: 'Открыть', group: `${e.allDay ? 'весь день' : timeRu(e.startsAt, tz)} ${clip(e.title, 50)}`, do: { type: 'open', href: `/calendar?view=day&event=${e.id}` } });
          }
        } else lines.push('Встреч сегодня больше нет.');
        // три главных дела — из «Фокуса дня», тем же расчётом
        let top: { id: string; rank: number; title: string | null; taskId: string | null; projectId: string | null; kind: string; status: string; deadlineAt: string | null }[] = [];
        let focusOn = false;
        if (d.focus) {
          try {
            const f = (await d.focus.today(v, ctx.now)) as any;
            if (f?.enabled) { focusOn = true; top = (f.top ?? []).filter((x: any) => x.status === 'active'); }
          } catch { top = []; }
        }
        if (top.length) {
          lines.push('', '3 главных дела:');
          for (const t of top.sort((a, b) => a.rank - b.rank)) {
            const title = t.title ?? 'задача';
            lines.push(`${t.rank}. ${title}${t.deadlineAt ? ` — срок ${dateRu(t.deadlineAt, tz)}` : ''}`);
            if (t.taskId) {
              buttons.push({ kind: 'act', label: 'Открыть', group: `#${t.rank} ${clip(title, 50)}`, do: { type: 'open', href: `/projects/${t.projectId ?? ''}/task/${t.taskId}` } });
              sources.push({ kind: 'task', id: String(t.taskId), title, url: `${ctx.base}/projects/${t.projectId ?? ''}/task/${t.taskId}` });
            }
          }
        } else if (focusOn) lines.push('', 'Тройка дня ещё не собрана — откройте «Фокус дня».');
        // кто на месте
        if (d.presence) {
          try {
            const snap = await d.presence.snapshot(ctx.tenantId);
            const online = snap.filter((p) => p.online && String(p.userId) !== String(ctx.user.userId));
            if (online.length) {
              const names = await d.db.many<{ id: string; full_name: string }>(`SELECT id::text, full_name FROM users WHERE tenant_id = $1 AND id = ANY($2::bigint[])`, [ctx.tenantId, online.map((p) => p.userId)]);
              const label = (p: { userId: string; status: string | null }) => `${names.find((n) => n.id === String(p.userId))?.full_name ?? '?'}${p.status === 'busy' ? ' (занят)' : p.status === 'away' ? ' (отошёл)' : ''}`;
              lines.push('', `На месте сейчас: ${online.slice(0, 8).map(label).join(', ')}${online.length > 8 ? ` и ещё ${online.length - 8}` : ''}.`);
            } else lines.push('', 'Сейчас в приложении никого из коллег нет.');
          } catch { /* присутствие — не главное в карточке */ }
        }
        // пусто — что подключить
        if (!events.length && !top.length) {
          lines.push('', 'Данных на сегодня мало.');
          buttons.push({ kind: 'fill', label: 'Расскажите голосом о задаче', text: 'Поставь задачу: ' });
          buttons.push({ kind: 'nav', label: 'Подключите календарь', href: '/calendar' });
        }
        buttons.push({ kind: 'nav', label: 'Открыть «Фокус дня»', href: '/focus' });
        buttons.push({ kind: 'schedule', label: 'Присылать каждое утро в 9:00', title: 'Мой день', instruction: 'Мой день: встречи по часам, 3 главных дела, кто на месте.', phrase: 'по будням в 9:00' });
        return { text: lines.join('\n'), sources, buttons };
      },
    },
    {
      name: 'my_plan', kind: 'read', direct: true,
      description: 'Тариф и оплата пространства: какой тариф, до какого числа оплачено, сколько людей, пробный период. Для «мой тариф», «когда оплата».',
      params: {},
      async run(ctx) {
        if (!d.billing) return { text: 'Сведения о тарифе недоступны.', sources: [] };
        const v = await d.billing.view(ctx.tenantId) as any;
        const tz = ctx.timezone || 'Europe/Moscow';
        const lines: string[] = [];
        const trial = v.status === 'TRIAL';
        if (trial) {
          const left = v.until ? Math.max(0, Math.ceil((new Date(v.until).getTime() - ctx.now.getTime()) / 86_400_000)) : null;
          lines.push(`Пробный период${v.until ? ` до ${dateRu(v.until, tz)}` : ''}${left != null ? ` (осталось ${left} ${plural(left, 'день', 'дня', 'дней')})` : ''}.`);
        }
        if (v.plan) lines.push(`Тариф «${v.plan.title}»${v.period === 'year' ? ', оплата за год' : ', оплата помесячно'}${v.until && !trial ? `, оплачено до ${dateRu(v.until, tz)}` : ''}.`);
        else if (!trial) lines.push('Платный тариф не подключён.');
        if (v.complimentary) lines.push('Доступ предоставлен бесплатно.');
        lines.push(`Статус: ${v.status === 'ACTIVE' ? 'активен' : v.status === 'TRIAL' ? 'пробный' : v.writable === false ? 'только чтение — нужна оплата' : String(v.status).toLowerCase()}. В пространстве ${v.members} ${plural(v.members, 'человек', 'человека', 'человек')}${v.seats ? `, оплачено мест: ${v.seats}` : ''}.`);
        if (v.autopay) lines.push('Автопродление включено.');
        if (v.partnerDiscount) lines.push(`Скидка партнёра ${v.partnerDiscount.pct}% до ${dateRu(v.partnerDiscount.until, tz)}.`);
        if (v.companyBonus && boss(ctx.user.role)) lines.push(companyLine(v.companyBonus));
        if (v.teamBonus) lines.push(`«Пригласить команду»: приглашено ${v.teamBonus.invited} из ${v.teamBonus.need} — за полный состав +${v.teamBonus.months} мес. бесплатно${v.teamBonus.grantedAt ? ' (уже начислено)' : ''}.`);
        return { text: lines.join('\n'), sources: [{ kind: 'project' as const, id: 'billing', title: 'Тариф и оплата', url: `${ctx.base}/settings/billing` }], buttons: [{ kind: 'nav', label: 'Открыть «Тариф и оплата»', href: '/settings/billing' }] };
      },
    },
    {
      name: 'referral', kind: 'read', direct: true,
      // #5219: модель звала этот инструмент на «какой процент получает партнёр» и отвечала
      // «денежных выплат нет» — путала акцию для коллег с партнёрской программой
      description: 'Реферальная ссылка пространства и акция «+1 месяц»: кого пригласили, сколько засчитано, что за это дают. Для «моя реферальная ссылка», «сколько я заработал по приглашениям». НЕ для партнёрской программы (процент партнёра, выплаты, 20 % и 30 %, приведённые компании) — на такие вопросы отвечай по базе знаний.',
      params: {},
      async run(ctx) {
        if (!d.account) return { text: 'Реферальная ссылка недоступна.', sources: [] };
        if (ctx.user.role === 'client') return { text: 'Приглашать команды могут сотрудники пространства.', sources: [] };
        const v0 = d.billing ? await d.billing.view(ctx.tenantId).catch(() => null) as any : null;
        // #5755: после запуска — ссылка для другой компании, она у владельца и руководителя
        if (v0?.companyBonus) {
          const src = [{ kind: 'project' as const, id: 'referral', title: 'Команда и пространство', url: `${ctx.base}/settings/team` }];
          const btn = [{ kind: 'nav' as const, label: 'Открыть «Команда и пространство»', href: '/settings/team' }];
          if (!boss(ctx.user.role)) return { text: 'Ссылка для другой компании — у владельца и руководителя, в «Команда и пространство». После первой оплаты компании к сроку вашего пространства добавится месяц.', sources: src };
          const link = await d.account.referralLink(ctx.tenantId);
          return { text: [`Ваша ссылка для другой компании: ${link.url}`, companyLine(v0.companyBonus), COMPANY_NOTE, PARTNER_NOTE].join('\n'), sources: src, buttons: btn };
        }
        const r = await d.account.referralLink(ctx.tenantId);
        const v = v0;
        const lines = [
          `Ваша реферальная ссылка: ${r.url}`,
          `По ней зарегистрировалось ${r.joined} ${plural(r.joined, 'команда', 'команды', 'команд')}.`,
        ];
        if (v?.teamBonus) lines.push(`Бонус «Пригласить команду»: приглашено ${v.teamBonus.invited} из ${v.teamBonus.need}; за полный состав — +${v.teamBonus.months} мес. бесплатно${v.teamBonus.grantedAt ? ' (начислено)' : ''}.`);
        // #5219: «Что даёт приглашение коллег?» — сама акция словами, а не только «месяцы»
        lines.push('Акция «+1 месяц за команду»: пригласите в пространство 6 коллег — и QEVO добавит месяц подписки бесплатно. Деньгами за приглашения не платят.');
        lines.push(PARTNER_NOTE);
        return { text: lines.join('\n'), sources: [{ kind: 'project' as const, id: 'referral', title: 'Пригласить команду', url: `${ctx.base}/settings/billing` }], buttons: [{ kind: 'nav', label: 'Открыть «Пригласить команду»', href: '/settings/billing' }] };
      },
    },
    {
      /*
        #5129 п. 1 и 3: «Сколько у меня задач со сроком сегодня?» шло через модель ~100 с, а число
        расходилось с меню: меню считает срок сегодня ВМЕСТЕ с просроченными. Тот же запрос, что
        у счётчика «Фокуса дня» (nav.repository), — без модели, и оба числа названы.
      */
      name: 'tasks_today', kind: 'read', direct: true,
      description: 'Мои задачи на сегодня: сколько со сроком сегодня и сколько просроченных — те же числа, что у «Фокуса дня» в меню.',
      params: {},
      async run(ctx) {
        const tz = ctx.timezone || 'Europe/Moscow';
        const { from, to } = dayBounds(ctx.now, tz);
        const rows = await d.db.many<{ id: string; project_id: string; title: string; due: Date; overdue: boolean }>(
          `SELECT t.id::text, t.project_id::text, t.title, ${personalDeadlineSql('t')} AS due, ${personalDeadlineSql('t')} < $3 AS overdue
             FROM tasks t JOIN projects p ON p.id = t.project_id
            WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.assignee_id = $2 AND t.closed_at IS NULL
              AND p.status <> 'archived' AND ${assigneeOwesSql('t')}
              AND ${personalDeadlineSql('t')} IS NOT NULL AND ${personalDeadlineSql('t')} <= $4
            ORDER BY ${personalDeadlineSql('t')} LIMIT 200`,
          [ctx.tenantId, ctx.user.userId, from, to],
        );
        const today = rows.filter((r) => !r.overdue);
        const late = rows.filter((r) => r.overdue);
        const n = (k: number) => `${k} ${plural(k, 'задача', 'задачи', 'задач')}`;
        const lines = [
          today.length ? `Со сроком сегодня — ${n(today.length)}.` : 'Задач со сроком сегодня нет.',
          late.length ? `Ещё ${late.length} ${plural(late.length, 'просроченная', 'просроченные', 'просроченных')} — они тоже в плане дня.` : '',
          rows.length ? `Всего на сегодня ${n(rows.length)}, как у «Фокуса дня» в меню.` : '',
        ].filter(Boolean);
        // #5487 п. 2: номер, название и срок каждой задачи — ссылкой, а не одни числа
        const SHOW = 30;
        const row = (r: (typeof rows)[number]) => `- ${taskLink(ctx.base, r.project_id, r.id, r.title)} — ${r.overdue ? 'срок был' : 'срок'} ${dateRu(r.due, tz)}`;
        if (today.length) lines.push('', '**Срок сегодня**', ...today.slice(0, SHOW).map(row));
        if (late.length) lines.push('', '**Просрочено**', ...late.slice(0, SHOW).map(row));
        const more = Math.max(0, today.length - SHOW) + Math.max(0, late.length - SHOW);
        if (more) lines.push('', `И ещё ${more} — в «Фокусе дня».`);
        return {
          text: lines.join('\n'),
          sources: [...today, ...late].slice(0, 8).map((r) => ({ kind: 'task' as const, id: r.id, title: r.title, url: `${ctx.base}/projects/${r.project_id}/task/${r.id}` })),
          buttons: [{ kind: 'nav', label: 'Открыть «Фокус дня»', href: '/focus' }],
        };
      },
    },
    {
      /*
        #5222 (прогон набора): «Кто у нас в команде?», «Какой у меня статус?», «Какой статус у
        Глеба?» — модель отвечала «не нашёл»: состава и статусов не было ни в одном инструменте.
        Те же данные, что «Команда и пространство» и меню аккаунта: роль, в сети ли, свой статус.
      */
      name: 'team_people', kind: 'read', direct: true,
      description: 'Кто в команде: сотрудники с ролями и текущим статусом (в сети, занят, отошёл). who — чей статус нужен (имя в любой форме, «я» — свой).',
      params: { who: 'имя сотрудника или «я» (необязательно)' },
      async run(ctx, p) {
        const rows = await d.db.many<{ id: string; full_name: string; role: string | null }>(
          `SELECT u.id::text, u.full_name, r.code AS role FROM users u LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.tenant_id = $1 AND u.is_active AND NOT u.is_service AND COALESCE(r.code, '') <> 'client' ORDER BY u.full_name`, [ctx.tenantId]);
        const snap = d.presence ? await d.presence.snapshot(ctx.tenantId).catch(() => []) : [];
        const st = (id: string) => {
          const s = snap.find((x) => String(x.userId) === id);
          const manual = s?.status === 'busy' ? 'занят, в фокусе' : s?.status === 'away' ? 'отошёл' : null;
          return manual ?? (s?.online ? 'в сети, свободен' : s?.lastSeenAt ? `не в сети, был(а) ${dateRu(s.lastSeenAt, ctx.timezone || 'Europe/Moscow')}` : 'ещё не заходил(а)');
        };
        const ROLE: Record<string, string> = { owner: 'владелец', manager: 'руководитель', member: 'сотрудник' };
        const who = typeof p.who === 'string' ? p.who.trim() : '';
        if (who) {
          const me = /^(я|мой|меня|мне|у меня)$/i.test(who);
          const hits = me ? rows.filter((u) => u.id === String(ctx.user.userId)) : rows.filter((u) => personMatches(who, u.full_name));
          if (!hits.length) return { text: `Сотрудника «${who}» в команде не нашёл — уточните имя.`, sources: [] };
          return { text: hits.map((u) => `${me ? 'Ваш статус' : u.full_name}: ${st(u.id)}.`).join('\n'), sources: [], buttons: me ? [{ kind: 'nav', label: 'Поменять статус', href: '/profile' }] : [] };
        }
        return {
          text: [`В команде ${rows.length} ${plural(rows.length, 'человек', 'человека', 'человек')}:`, ...rows.map((u) => `— ${u.full_name}${u.role ? `, ${ROLE[u.role] ?? u.role}` : ''} · ${st(u.id)}`)].join('\n'),
          sources: [{ kind: 'project' as const, id: 'team', title: 'Команда и пространство', url: `${ctx.base}/settings/team` }],
          buttons: [{ kind: 'nav', label: 'Открыть «Команда и пространство»', href: '/settings/team' }],
        };
      },
    },
    {
      name: 'partner_program', kind: 'read', direct: true,
      description: 'Условия партнёрской программы QEVO: какой процент получает партнёр, выплаты, 20 % и 30 %, что дают приведённые компании, чем программа отличается от акции «+1 месяц».',
      params: {},
      async run() {
        return {
          text: [
            PARTNER_NOTE,
            companyReferralLive()
              ? 'Это не «месяц за компанию» по ссылке из приложения: за одну приведённую компанию начисляется что-то одно — месяц или 20 %. Скидка 5 % у компании — только по партнёрской ссылке или промокоду.'
              : 'Это не акция «+1 месяц за команду»: та — про коллег в вашем пространстве, за 6 приглашённых — месяц подписки бесплатно.',
          ].join('\n'),
          sources: [{ kind: 'project' as const, id: 'partners', title: 'Партнёрам', url: 'https://qevo.one/partners/' }],
        };
      },
    },
    {
      name: 'booking_link', kind: 'read', direct: true,
      description: 'Моя ссылка для записи ко мне на встречу (страница /book). Для «дай ссылку для записи».',
      params: {},
      async run(ctx) {
        if (!d.booking) return { text: 'Запись по ссылке недоступна.', sources: [] };
        const types = await d.booking.types(ctx.tenantId, ctx.user.userId) as { url: string; title: string; durationMin: number }[];
        if (!types.length) return { text: 'Ссылок для записи пока нет — настроить можно в «Календаре».', sources: [], buttons: [{ kind: 'nav', label: 'Открыть календарь', href: '/calendar' }] };
        return {
          text: ['Ссылки для записи ко мне:', ...types.slice(0, 5).map((t) => `— ${t.title} (${t.durationMin} мин): ${t.url}`)].join('\n'),
          sources: [{ kind: 'project' as const, id: 'booking', title: 'Запись по ссылке', url: `${ctx.base}/calendar` }],
        };
      },
    },
    {
      name: 'invite_link', kind: 'write',
      description: 'Создать ссылку-приглашение в команду (роль сотрудник или руководитель), действует 7 дней. Для «пригласи сотрудника», «дай ссылку приглашения».',
      params: { role: 'member | manager (по умолчанию member)' },
      async preview(ctx, p) {
        if (ctx.user.role !== 'owner' && ctx.user.role !== 'manager') throw AppException.forbidden('Ссылки-приглашения создают владелец и руководители.');
        const role = p.role === 'manager' ? 'manager' : 'member';
        return { text: `Создам ссылку-приглашение в команду на роль «${role === 'manager' ? 'руководитель' : 'сотрудник'}», действует 7 дней. По ней человек регистрируется и сразу попадает в ваше пространство.`, params: { role } };
      },
      async execute(ctx, p) {
        if (!d.invites) throw AppException.conflict('Приглашения недоступны.');
        const r = await d.invites.createLink(ctx.tenantId, ctx.user.userId, { role: p.role === 'manager' ? 'manager' : 'member', expiresInDays: 7 });
        const url = `${ctx.base}/?join=${r.token}`;
        return { text: `Ссылка-приглашение готова (действует 7 дней): ${url}`, output: { url, id: String(r.id) }, sources: [{ kind: 'project' as const, id: 'invite', title: 'Команда и пространство', url: `${ctx.base}/settings/team` }] };
      },
      async undo(ctx, output) {
        if (d.invites && output.id) await d.invites.deactivateLink(ctx.tenantId, String(output.id));
        return 'Ссылка-приглашение отключена.';
      },
    },
    {
      name: 'quiet_hours', kind: 'write',
      description: 'Тихие часы уведомлений ночью: on=true — не беспокоить с 22:00 до 08:00, on=false — снять. Для «выключи уведомления ночью».',
      params: { on: 'true | false', from: 'HH:MM (по умолчанию 22:00)', to: 'HH:MM (по умолчанию 08:00)' },
      async preview(_ctx, p) {
        const on = p.on !== false && p.on !== 'false';
        const from = /^\d{2}:\d{2}$/.test(String(p.from ?? '')) ? String(p.from) : '22:00';
        const to = /^\d{2}:\d{2}$/.test(String(p.to ?? '')) ? String(p.to) : '08:00';
        return { text: on ? `Включу тихие часы: уведомления не будут приходить с ${from} до ${to}.` : 'Выключу тихие часы: уведомления снова будут приходить ночью.', params: { on, from, to } };
      },
      async execute(ctx, p) {
        if (!d.account) throw AppException.conflict('Настройки уведомлений недоступны.');
        const on = p.on !== false && p.on !== 'false';
        const before = await d.account.notifyModes(ctx.tenantId, ctx.user.userId) as { quietFrom: string | null; quietTo: string | null };
        await d.account.setNotifyModes(ctx.tenantId, ctx.user.userId, on ? { quietFrom: String(p.from ?? '22:00'), quietTo: String(p.to ?? '08:00') } : { quietFrom: null, quietTo: null });
        return { text: on ? `Тихие часы включены: с ${p.from ?? '22:00'} до ${p.to ?? '08:00'} уведомления не придут.` : 'Тихие часы выключены.', output: { before }, sources: [{ kind: 'project' as const, id: 'notify', title: 'Профиль · уведомления', url: `${ctx.base}/profile/notify` }] };
      },
      async undo(ctx, output) {
        const b = (output.before ?? {}) as { quietFrom?: string | null; quietTo?: string | null };
        if (d.account) await d.account.setNotifyModes(ctx.tenantId, ctx.user.userId, { quietFrom: b.quietFrom ?? null, quietTo: b.quietTo ?? null });
        return 'Вернул прежние тихие часы.';
      },
    },
    {
      name: 'guest_link', kind: 'write',
      description: 'Гостевая ссылка на созвон для человека без аккаунта (клиент, подрядчик): действует сутки. Для «дай гостевую ссылку».',
      params: { label: 'для кого (необязательно)', hours: 'срок действия в часах (по умолчанию 24)' },
      async preview(_ctx, p) {
        const hours = Math.max(1, Math.min(168, Number(p.hours) || 24));
        return { text: `Создам гостевую ссылку на созвон${p.label ? ` для «${String(p.label).slice(0, 80)}»` : ''}, действует ${hours} ч. Гость войдёт без регистрации, встреча начнётся в вашей комнате.`, params: { label: p.label ? String(p.label).slice(0, 80) : null, hours } };
      },
      async execute(ctx, p) {
        if (!d.guests) throw AppException.conflict('Гостевые ссылки недоступны.');
        const r = await d.guests.create(ctx.tenantId, ctx.user.userId, { label: (p.label as string | null) ?? 'Гостевая ссылка от QEVO-бота', ttlHours: Number(p.hours) || 24 });
        return { text: `Гостевая ссылка на созвон: ${r.url}${r.expiresAt ? ` (до ${dateRu(r.expiresAt, ctx.timezone || 'Europe/Moscow')})` : ''}`, output: { url: r.url, id: String(r.id) }, sources: [] };
      },
    },

    {
      /*
        #5239, п. 1: «запусти фокус на 25 минут по задаче …» — тот же фокус, что кнопка «Начать
        фокус» в карточке: таймер, уведомления придерживаются, статус «в фокусе».
      */
      name: 'focus_start', kind: 'write',
      description: 'Запустить фокус-таймер (глубокая работа без уведомлений) на N минут, можно по задаче. Для «запусти фокус», «фокус на 25 минут по задаче X», «помидор на полчаса».',
      params: { minutes: 'сколько минут, 5–120 (по умолчанию 25)', task: 'задача: номер (#123) или слова из названия (необязательно)' },
      async preview(ctx, p) {
        if (!d.focusSessions) throw AppException.conflict('Фокус сейчас недоступен.');
        if (ctx.user.role === 'client') throw AppException.forbidden('Фокус доступен сотрудникам.');
        const minutes = Math.max(5, Math.min(120, Math.round(Number(p.minutes) || 25)));
        const task = typeof p.task === 'string' && p.task.trim() ? await taskByText(ctx, p.task) : null;
        if (typeof p.task === 'string' && p.task.trim() && !task) throw AppException.notFound(`Задачу «${p.task.trim()}» не нашёл — уточните номер или название.`);
        return {
          text: `Запущу фокус на ${minutes} мин${task ? ` по задаче #${task.id} «${clip(task.title, 80)}»` : ''}. Уведомления придержу до конца, коллеги увидят статус «в фокусе».`,
          params: { minutes, taskId: task?.id ?? null, taskTitle: task?.title ?? null },
        };
      },
      async execute(ctx, p) {
        if (!d.focusSessions) throw AppException.conflict('Фокус сейчас недоступен.');
        const me = { tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role };
        const s = await d.focusSessions.start(me, { minutes: Number(p.minutes) || 25, taskId: (p.taskId as string | null) ?? null }) as { id?: string | number } | null;
        return {
          text: `Фокус запущен на ${p.minutes} мин${p.taskId ? ` по задаче #${p.taskId}` : ''}. Таймер — вверху экрана, там же пауза и «Завершить».`,
          output: { sessionId: s?.id != null ? String(s.id) : null },
          sources: p.taskId ? [{ kind: 'task' as const, id: String(p.taskId), title: String(p.taskTitle ?? `#${p.taskId}`), url: `${ctx.base}/task/${p.taskId}` }] : [],
        };
      },
      async undo(ctx, output) {
        if (d.focusSessions && output.sessionId) await d.focusSessions.finish({ tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role }, String(output.sessionId), 'cancelled').catch(() => undefined);
        return 'Фокус остановлен.';
      },
    },
    {
      /* #5239, п. 2: «позвони команде проекта Сайт» — кнопка созвона с участниками этого проекта. */
      name: 'call_project_team', kind: 'read', direct: true,
      description: 'Позвать в созвон команду проекта: участников проекта по его названию. Для «позвони команде проекта X», «созвон с командой X», «собери проект X на созвон».',
      params: { project: 'название проекта' },
      async run(ctx, p) {
        const name = typeof p.project === 'string' ? p.project.trim() : '';
        const proj = name ? await projectByName(ctx, name) : null;
        if (!proj) return { text: name ? `Проект «${name}» не нашёл — уточните название.` : 'Какому проекту позвонить? Напишите название.', sources: [] };
        const rows = await d.db.many<{ id: string; full_name: string }>(
          `SELECT DISTINCT u.id::text, u.full_name FROM users u JOIN projects p ON p.tenant_id = u.tenant_id AND p.id = $2
            LEFT JOIN roles r ON r.id = u.role_id
            WHERE u.tenant_id = $1 AND u.is_active AND NOT u.is_service AND COALESCE(r.code, '') <> 'client' AND u.id <> $3::bigint
              AND (u.id = p.owner_user_id OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = u.id))
            ORDER BY u.full_name LIMIT 30`, [ctx.tenantId, proj.id, ctx.user.userId]);
        const link = { kind: 'project' as const, id: proj.id, title: proj.name, url: `${ctx.base}/projects/${proj.id}` };
        if (!rows.length) return { text: `В проекте «${proj.name}» кроме вас никого нет — звонить некому. Добавьте участников в настройках проекта.`, sources: [link] };
        return {
          text: `Команда проекта «${proj.name}»: ${rows.map((r) => r.full_name).join(', ')}. Нажмите «Позвонить» — звонок придёт всем сразу.`,
          sources: [link],
          buttons: [{ kind: 'ui', action: 'call', label: `Позвонить (${rows.length})`, arg: rows.map((r) => r.id).join(',') }],
        };
      },
    },
    {
      /* #5239, п. 3: «поставь плановую дату проекта Сайт на 20 декабря» — тот же план, что в «Пульсе» → «Прогноз». */
      name: 'project_target_date', kind: 'write',
      description: 'Задать или снять плановую дату (срок) проекта. Для «поставь плановую дату проекта X на 20 декабря», «срок проекта X — конец месяца», «убери плановую дату проекта X».',
      params: { project: 'название проекта', date: 'дата ГГГГ-ММ-ДД или «20 декабря»; пусто или «нет» — снять дату' },
      async preview(ctx, p) {
        if (!d.pulse) throw AppException.conflict('Плановая дата сейчас недоступна.');
        const name = typeof p.project === 'string' ? p.project.trim() : '';
        const proj = name ? await projectByName(ctx, name) : null;
        if (!proj) throw AppException.notFound(name ? `Проект «${name}» не нашёл — уточните название.` : 'Напишите название проекта.');
        const tz = ctx.timezone || 'Europe/Moscow';
        const clear = p.date == null || /^(|нет|снять|убрать|null)$/i.test(String(p.date).trim());
        const date = clear ? null : isoDate(p.date, tz);
        if (!clear && !date) throw AppException.validation('Не понял дату — напишите, например, «20 декабря» или 20.12.2026.');
        const cur = await d.db.one<{ d: string | null }>(`SELECT to_char(target_date, 'YYYY-MM-DD') AS d FROM projects WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, proj.id]);
        const show = (x: string | null) => (x ? dateRu(`${x}T12:00:00Z`, 'UTC') : 'не задана');
        return {
          text: date ? `Поставлю плановую дату проекта «${proj.name}»: ${show(date)} (сейчас ${show(cur?.d ?? null)}). Её видно в «Пульсе» → «Прогноз» и в паспорте проекта.` : `Сниму плановую дату проекта «${proj.name}» (сейчас ${show(cur?.d ?? null)}).`,
          params: { projectId: proj.id, projectName: proj.name, date, before: cur?.d ?? null },
        };
      },
      async execute(ctx, p) {
        if (!d.pulse) throw AppException.conflict('Плановая дата сейчас недоступна.');
        await d.pulse.setTargetDate({ tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role }, String(p.projectId), (p.date as string | null) ?? null);
        const show = (x: unknown) => (x ? dateRu(`${x}T12:00:00Z`, 'UTC') : '');
        return {
          text: p.date ? `Плановая дата проекта «${p.projectName}» — ${show(p.date)}.` : `Плановая дата проекта «${p.projectName}» снята.`,
          output: { projectId: p.projectId, before: p.before ?? null },
          sources: [{ kind: 'project' as const, id: String(p.projectId), title: String(p.projectName), url: `${ctx.base}/radar?show=forecast` }],
        };
      },
      async undo(ctx, output) {
        if (d.pulse) await d.pulse.setTargetDate({ tenantId: ctx.tenantId, userId: ctx.user.userId, role: ctx.user.role }, String(output.projectId), (output.before as string | null) ?? null);
        return 'Вернул прежнюю плановую дату.';
      },
    },
    {
      /*
        #5242: «Сколько стоит QEVO на 10 человек?» шёл 32 с — справочник и поиск по базе вместе
        переросли порог быстрой модели, и отвечала сильная. Цена — арифметика по действующему
        тарифу: считаем сами, мгновенно и без ошибок в умножении.
      */
      name: 'price_quote', kind: 'read', direct: true,
      description: 'Стоимость QEVO: цена за человека в месяц и за год, сумма на N человек. Для «сколько стоит QEVO», «цена на 10 человек», «стоимость для команды из 5».',
      params: { people: 'сколько человек в команде (необязательно)' },
      async run(ctx, p) {
        const plan = await d.db.one<{ title: string; price_rub: string; price_year_rub: string | null }>(
          `SELECT title, price_rub::text, price_year_rub::text FROM billing_plans WHERE is_active AND per_member ORDER BY sort_order, price_rub LIMIT 1`);
        if (!plan) return { text: 'Цены сейчас не нашёл — откройте «Тариф и оплата».', sources: [] };
        const usd = serverIsEn();
        const month = usd ? USD_PRICE.month : Number(plan.price_rub);
        const year = usd ? USD_PRICE.year : plan.price_year_rub ? Number(plan.price_year_rub) : null;
        const rub = (x: number) => (usd ? `$${Math.round(x).toLocaleString('en-US')}` : `${Math.round(x).toLocaleString('ru-RU')} ₽`);
        const n = Math.max(0, Math.min(10_000, Math.round(Number(p.people) || 0)));
        const yearMonth = year ? year / 12 : null;
        const lines = [`Тариф ${plan.title}: ${yearMonth ? `${rub(yearMonth)} за пользователя в месяц при оплате за год, ` : ''}${rub(month)} при помесячной оплате. Всё включено: задачи, мессенджер, созвоны, ИИ (1 000 000 токенов в месяц на пространство) и служба заботы.`];
        if (n > 0) {
          lines.push(`На ${n} ${plural(n, 'человека', 'человек', 'человек')}: ${rub(month * n)} в месяц при помесячной оплате${year ? ` или ${rub(year * n)} за год (выходит ${rub((year * n) / 12)} в месяц)` : ''}.`);
        }
        lines.push('Первые 14 дней бесплатно, карта не нужна, автосписаний нет. Сумма считается по числу пользователей в пространстве.');
        return {
          text: lines.join('\n'),
          sources: [{ kind: 'project' as const, id: 'billing', title: 'Тариф и оплата', url: `${ctx.base}/settings/billing` }],
          buttons: [{ kind: 'nav', label: 'Открыть «Тариф и оплата»', href: '/settings/billing' }],
        };
      },
    },
    {
      /* #5239, п. 4: «сколько ИИ израсходовано» — та же шкала, что «Настройки → Лимиты ИИ». */
      name: 'ai_usage', kind: 'read', direct: true,
      description: 'Расход ИИ пространства в этом месяце: сколько токенов использовано из лимита 1 000 000, когда лимит обновится, прогноз до конца месяца, свой ключ. Для «сколько ИИ израсходовано», «сколько токенов осталось», «расход ИИ».',
      params: {},
      async run(ctx) {
        if (!d.aiSettings) return { text: 'Расход ИИ сейчас не посчитать — откройте «Настройки → Лимиты ИИ».', sources: [] };
        const l = await d.aiSettings.limit(ctx.tenantId);
        const tz = ctx.timezone || 'Europe/Moscow';
        const n = (x: number) => Math.round(x).toLocaleString('ru-RU');
        const buttons = [{ kind: 'nav' as const, label: 'Открыть «Лимиты ИИ»', href: '/settings/ai-plan' }];
        const src = [{ kind: 'project' as const, id: 'ai-plan', title: 'Лимиты ИИ', url: `${ctx.base}/settings/ai-plan` }];
        if (l.own) return { text: `ИИ работает на вашем ключе — лимита QEVO нет, оплата идёт нейросети напрямую. Через QEVO в этом месяце ушло ${n(l.tokensUsed)} токенов.`, sources: src, buttons };
        if (l.platform || l.tokensLimit == null) return { text: `Лимита ИИ у этого пространства нет. В этом месяце использовано ${n(l.tokensUsed)} токенов.`, sources: src, buttons };
        const pct = Math.min(100, Math.round((l.tokensUsed / l.tokensLimit) * 100));
        const left = Math.max(0, l.tokensLimit - l.tokensUsed);
        const lines = [
          `ИИ в этом месяце: использовано ${n(l.tokensUsed)} из ${n(l.tokensLimit)} токенов (${pct} %), осталось ${n(left)}.`,
          l.resetsAt ? `Лимит обновится ${dateRu(l.resetsAt, tz)}.` : '',
          !l.allowed ? 'Лимит закончился: ИИ-функции встали до обновления. Чтобы продолжить сейчас — подключите свой ключ Kimi в «Интеграциях», остальной QEVO работает как обычно.'
            : l.forecast && l.forecast > l.tokensLimit ? `При таком темпе лимита не хватит до конца месяца (прогноз ${n(l.forecast)}). Можно заранее подключить свой ключ Kimi в «Интеграциях».` : '',
        ].filter(Boolean);
        return { text: lines.join('\n'), sources: src, buttons: l.allowed ? buttons : [...buttons, { kind: 'nav' as const, label: 'Подключить ключ', href: '/settings/integrations' }] };
      },
    },
  ];
  return tools;
}
