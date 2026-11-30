import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { AiService } from '../ai/ai.service';
import { SprintsService, Viewer } from './sprints.service';
import { plural } from './sprint-rules';

const json = (raw: string): unknown => {
  const m = String(raw ?? '').replace(/```(?:json)?/gi, '').match(/[[{][\s\S]*[\]}]/);
  try { return m ? JSON.parse(m[0]) : null; } catch { return null; }
};
const DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/**
 * QEVO Bot в спринтах (#5079): п. 2.2 — предлагает состав спринта под цель, не превышая темп
 * каждого; п. 6 — черновик ретро по чатам и созвонам недели. Ничего не применяет сам:
 * «Добавить все» и «Завершить» нажимает человек.
 */
@Injectable()
export class SprintsAiService {
  private readonly log = new Logger('SprintsAi');
  constructor(private readonly db: DbService, private readonly ai: AiService, private readonly sprints: SprintsService) {}

  /** Решения и договорённости из чатов и созвонов проекта за последние 14 дней — источники. */
  private async decisions(tenantId: string, projectIds: string[], since: string) {
    return this.db.many<{ text: string; at: string; src: string }>(
      `SELECT left(d.text, 300) AS text, to_char(d.created_at, 'DD.MM') AS at, CASE WHEN d.meeting_id IS NOT NULL THEN 'созвон' ELSE 'чат' END AS src
         FROM decisions d WHERE d.tenant_id = $1 AND d.project_id = ANY($2::bigint[]) AND d.created_at >= $3::date
        ORDER BY d.created_at DESC LIMIT 30`, [tenantId, projectIds, since]).catch(() => []);
  }

  async propose(v: Viewer, sprintId: string, goalHint?: string) {
    const d = await this.sprints.detail(v, sprintId);
    const space = await this.sprints.space(v, d.space.id);
    const goal = (goalHint ?? '').trim() || d.sprint.goal || '';
    const byPoints = space.scrum && space.estimate_mode !== 'none';
    // в Scrum без velocity (первый спринт) — ориентир по темпу команды в задачах
    const plan = Math.max(1, (d.plan ?? d.teamTempo) - (byPoints && d.plan != null ? d.progress.total : d.tasks.length));
    // темп каждого: уже взятое в спринт уменьшает запас
    const load = new Map(d.load.map((l) => [l.userId, { left: (l.capacity == null ? 99 : Math.max(0, l.capacity - l.planned)), name: l.name }]));
    const tempoRows = await this.db.many<{ uid: string; name: string; n: number }>(
      `SELECT t.assignee_id::text AS uid, u.full_name AS name, count(*)::int AS n FROM tasks t JOIN users u ON u.id = t.assignee_id
        WHERE t.tenant_id = $1 AND t.closed_at > now() - interval '28 days' AND t.assignee_id IS NOT NULL GROUP BY 1, 2`, [v.tenantId]);
    for (const r of tempoRows) if (!load.has(r.uid)) load.set(r.uid, { left: Math.max(1, Math.round(r.n / 4)), name: r.name });
    const candidates = d.backlog.filter((t) => !byPoints || (t.points ?? 0) > 0).slice(0, 80);
    const pids = await this.sprints.projectIdsOf(space);
    const since = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
    const sources = await this.decisions(v.tenantId, pids, since);

    // модель выбирает и объясняет; правило ниже проверяет темп и ничего лишнего не пропускает
    let picked: { id: string; why?: string }[] = [];
    let skipped: { id: string; why: string }[] = [];
    try {
      const raw = await this.ai.generate(v.tenantId,
        `Ты планируешь недельный спринт команды. Выбери задачи из бэклога под цель спринта: сначала то, что прямо ведёт к цели,
потом по приоритету и сроку. Учитывай решения из чатов и созвонов. Не превышай запас задач каждого исполнителя (поле left).
Всего не больше ${plan} ${byPoints ? 'очков' : 'задач'}. Ответь только JSON: {"pick":[{"id":"..","why":"коротко"}],"skip":[{"id":"..","why":"почему не беру"}]}`,
        JSON.stringify({
          goal, plan, unit: byPoints ? 'points' : 'tasks',
          people: [...load.entries()].map(([id, x]) => ({ id, name: x.name, left: x.left })),
          backlog: candidates.map((t) => ({ id: t.id, title: t.title, assignee: t.assigneeId, priority: t.priority, deadline: t.deadlineAt, points: t.points })),
          decisions: sources.map((s) => `${s.at} ${s.src}: ${s.text}`),
        }).slice(0, 14000), 'sprint_plan');
      const p = json(raw) as { pick?: { id: string; why?: string }[]; skip?: { id: string; why: string }[] } | null;
      picked = (p?.pick ?? []).filter((x) => candidates.some((c) => c.id === String(x.id))).map((x) => ({ id: String(x.id), why: x.why }));
      // причины пропуска пишем сами (по темпу): у модели проскакивало «left=0» и прочие поля запроса
      skipped = [];
    } catch (e) { this.log.warn(`состав спринта, модель: ${(e as Error).message} — по правилам`); }
    if (!picked.length) picked = candidates.map((t) => ({ id: t.id }));

    // правило: темп каждого и общий план
    const out: { id: string; title: string; assigneeId: string | null; assigneeName: string | null; due: string | null; why?: string }[] = [];
    let used = 0;
    const left = new Map([...load.entries()].map(([k, x]) => [k, x.left]));
    for (const p of picked) {
      const t = candidates.find((c) => c.id === p.id);
      if (!t) continue;
      const w = byPoints ? (t.points ?? 0) : 1;
      if (used + w > plan) break;
      if (t.assigneeId) {
        const l = left.get(t.assigneeId) ?? 1;
        if (l < w) {
          if (!skipped.some((s) => s.id === t.id)) skipped.push({ id: t.id, why: `${t.assigneeName ?? 'исполнитель'} — уже ${byPoints ? 'весь velocity' : 'весь темп за неделю'}` });
          continue;
        }
        left.set(t.assigneeId, l - w);
      }
      used += w;
      const due = t.deadlineAt ? DOW[new Date(t.deadlineAt).getDay()] : null;
      out.push({ id: t.id, title: t.title, assigneeId: t.assigneeId, assigneeName: t.assigneeName, due, why: p.why });
    }
    const tempoLo = Math.max(1, Math.round(d.teamTempo * 0.9)); const tempoHi = Math.max(tempoLo, Math.round(d.teamTempo * 1.1));
    const skipLines = skipped.slice(0, 3).map((s) => {
      const t = candidates.find((c) => c.id === s.id);
      return t ? `Не беру «${t.title}»: ${s.why}.` : null;
    }).filter(Boolean);
    const src = [goal ? 'цель спринта' : null, 'приоритеты и сроки в бэклоге', ...[...new Set(sources.map((s) => `${s.src === 'созвон' ? 'созвон' : 'чат'} ${s.at}`))].slice(0, 3)].filter(Boolean);
    const text = [
      `Предлагаю ${out.length} ${byPoints ? `${plural(out.length, 'задачу', 'задачи', 'задач')} (${used} ${plural(used, 'очко', 'очка', 'очков')})` : plural(out.length, 'задачу', 'задачи', 'задач')}. ${byPoints && d.velocity ? `Это velocity команды за 5 спринтов (${d.velocity}).` : `Это темп команды за последние 4 недели (${tempoLo === tempoHi ? tempoLo : `${tempoLo}-${tempoHi}`} в неделю).`}`,
      ...skipLines,
      `Источники: ${src.join(', ')}.`,
    ].join('\n');
    return { goal, items: out, text, plan, used };
  }

  /** Черновик ретро (п. 6): что помогло, что мешало, что меняем — по задачам, чатам, созвонам и стендапам. */
  async retroDraft(v: Viewer, sprintId: string) {
    const d = await this.sprints.detail(v, sprintId);
    const space = await this.sprints.space(v, d.space.id);
    const pids = await this.sprints.projectIdsOf(space);
    const msgs = await this.db.many<{ name: string | null; body: string; at: string }>(
      `SELECT u.full_name AS name, left(m.body, 280) AS body, to_char(m.created_at, 'DD.MM') AS at
         FROM chat_messages m JOIN chats c ON c.id = m.chat_id LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id = $1 AND (c.project_id = ANY($2::bigint[]) OR c.linked_project_id = ANY($2::bigint[]))
          AND m.deleted_at IS NULL AND NOT m.is_ai AND m.created_at >= $3::date AND m.created_at < $4::date + 1 AND length(m.body) > 15
        ORDER BY m.created_at DESC LIMIT 80`, [v.tenantId, pids, d.sprint.startsOn, d.sprint.endsOn]).catch(() => []);
    const standups = await this.db.many<{ name: string; blockers: string | null }>(
      `SELECT u.full_name AS name, s.blockers FROM sprint_standups s JOIN users u ON u.id = s.user_id
        WHERE s.sprint_id = $1 AND s.status = 'sent' AND COALESCE(s.blockers, '') <> '' LIMIT 30`, [sprintId]).catch(() => []);
    const sources = await this.decisions(v.tenantId, pids, d.sprint.startsOn);
    const facts = {
      sprint: d.sprint.name, goal: d.sprint.goal, total: d.tasks.length, withoutAssignee: d.tasks.filter((t) => !t.assigneeId).length, done: d.tasks.filter((t) => t.done).map((t) => t.title).slice(0, 30),
      notDone: d.tasks.filter((t) => !t.done).map((t) => `${t.title} (${t.assigneeName ?? 'без исполнителя'}, ${t.columnName ?? ''})`).slice(0, 20),
      keyResults: d.keyResults.map((k) => `${k.done ? '✓' : '✗'} ${k.title}`),
      chat: msgs.map((m) => `${m.at} ${m.name ?? ''}: ${m.body}`), decisions: sources.map((s) => `${s.at} ${s.src}: ${s.text}`),
      blockers: standups.map((s) => `${s.name}: ${s.blockers}`),
    };
    try {
      const raw = await this.ai.generate(v.tenantId,
        `Подготовь черновик ретро недельного спринта по фактам. Коротко, по-деловому, без воды и без оценок людей. Только то, что есть в фактах: не обобщай одну задачу до «всех задач», не придумывай проблем, которых в фактах нет; цифры бери из фактов.
Ответь JSON: {"helped":"что помогло — 1-2 факта","hindered":"что мешало — 1-2 факта","change":"что меняем — одно конкретное действие на следующий спринт"}`,
        JSON.stringify(facts).slice(0, 14000), 'sprint_retro');
      const r = json(raw) as { helped?: string; hindered?: string; change?: string } | null;
      if (r?.helped || r?.hindered || r?.change) return { helped: String(r.helped ?? ''), hindered: String(r.hindered ?? ''), change: String(r.change ?? ''), ai: true };
    } catch (e) { this.log.warn(`ретро, модель: ${(e as Error).message}`); }
    // без модели — по фактам
    const done = d.tasks.filter((t) => t.done).length;
    const stuck = d.tasks.filter((t) => !t.done);
    return {
      helped: done ? `закрыто ${done} из ${d.tasks.length} задач${d.keyResults.some((k) => k.done) ? `, достигнуто: ${d.keyResults.filter((k) => k.done).map((k) => k.title).join(', ')}` : ''}.` : '',
      hindered: stuck.length ? `не успели: ${stuck.slice(0, 3).map((t) => `«${t.title}»`).join(', ')}.` : '',
      change: stuck.length ? 'план следующего спринта — по фактическому темпу команды.' : '',
      ai: false,
    };
  }
}
