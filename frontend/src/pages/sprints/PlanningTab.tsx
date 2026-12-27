import { useMemo, useState } from 'react';
import { ApiError } from '../../lib/api';
import { confirmAction } from '../../components/ui/dialog';
import { Select } from '../../components/ui/select';
import { Term } from './SprintHelp';
import { dowShort, dueShort, plural, Proposal, SprintDetail, SprintTask, sprintLabel, sprintsApi, statusTag } from './sprints-api';

const READY = { ready: ['готово к спринту', 'ok'], need_estimate: ['нужна оценка', 'warn'], need_description: ['нужно описание', 'warn'] } as const;
const PRIO: Record<string, string> = { urgent: 'срочный', high: 'высокий', low: 'низкий' };

/**
 * Вкладка «Планирование» (п. 2.1, 2.2, 12.2): слева бэклог, справа спринт, сверху полосы
 * загрузки по людям. Задачи переносятся перетаскиванием или массово; QEVO Bot предлагает
 * состав и ничего не добавляет без «Добавить все».
 */
export function PlanningTab({ d, users, onChanged, onOpenTask }: {
  d: SprintDetail; users: { id: string; name: string }[]; onChanged: () => void; onOpenTask: (projectId: string, taskId: string) => void;
}) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [over, setOver] = useState<'sprint' | 'backlog' | null>(null);
  const [drag, setDrag] = useState<{ id: string; from: 'sprint' | 'backlog' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [bot, setBot] = useState<null | 'loading' | Proposal>(null);
  const [showList, setShowList] = useState(false);
  const [projFilter, setProjFilter] = useState('');
  const scrum = d.space.scrum;
  const byPoints = d.progress.unit === 'points';
  const team = d.space.kind === 'team';
  const backlog = useMemo(() => d.backlog.filter((t) => !projFilter || t.projectId === projFilter), [d.backlog, projFilter]);
  const tasks = useMemo(() => d.tasks.filter((t) => !projFilter || t.projectId === projFilter), [d.tasks, projFilter]);
  const projects = useMemo(() => [...new Map([...d.backlog, ...d.tasks].map((t) => [t.projectId, t.projectName])).entries()], [d.backlog, d.tasks]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr('');
    try { await fn(); setSel(new Set()); onChanged(); }
    catch (e) {
      if (e instanceof ApiError && (e.details as { needForce?: boolean } | undefined)?.needForce) {
        if (await confirmAction({ title: 'Задача уже в другом спринте', description: e.message, confirmLabel: 'Убрать оттуда и добавить' })) {
          try { await sprintsApi.addTasks(d.sprint.id, drag ? [drag.id] : [...sel], true); setSel(new Set()); onChanged(); } catch (x) { setErr(x instanceof ApiError ? x.message : 'Не получилось'); }
        }
      } else setErr(e instanceof ApiError ? e.message : 'Не получилось');
    } finally { setBusy(false); }
  };
  const toSprint = (ids: string[]) => {
    // баг 13: задача без оценки в Scrum — говорим сразу, без запроса на сервер
    if (scrum && byPoints) {
      const noEst = ids.map((id) => d.backlog.find((t) => t.id === id)).filter((t): t is SprintTask => !!t && !t.retro && t.points == null);
      if (noEst.length) { setErr(`Сначала оцените ${noEst.map((t) => `«${t.title}»`).join(', ')}: без оценки задача в спринт Scrum не добавляется.`); return Promise.resolve(); }
    }
    return run(() => sprintsApi.addTasks(d.sprint.id, ids));
  };
  const toBacklog = (ids: string[]) => run(() => sprintsApi.toBacklog(d.space.id, ids));
  const drop = (zone: 'sprint' | 'backlog', beforeId?: string) => {
    setOver(null);
    if (!drag) return;
    if (zone === 'sprint' && drag.from === 'backlog') void toSprint([drag.id]);
    else if (zone === 'backlog' && drag.from === 'sprint') void toBacklog([drag.id]);
    else if (zone === 'backlog' && drag.from === 'backlog' && scrum && beforeId && beforeId !== drag.id) {
      // порядок бэклога продукта — перетаскиванием, только владелец продукта
      const ids = d.backlog.map((t) => t.id).filter((x) => x !== drag.id);
      ids.splice(ids.indexOf(beforeId), 0, drag.id);
      void run(() => sprintsApi.reorder(d.space.id, ids));
    }
    setDrag(null);
  };
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const propose = async () => {
    setBot('loading'); setErr('');
    try { setBot(await sprintsApi.propose(d.sprint.id, d.sprint.goal ?? undefined)); } catch (e) { setBot(null); setErr(e instanceof ApiError ? e.message : 'QEVO-бот не ответил'); }
  };
  const total = byPoints ? d.tasks.reduce((n, t) => n + (t.points ?? 0), 0) : d.tasks.length;
  const noEstimate = d.tasks.filter((t) => t.points == null && !t.done && !t.retro).length;
  const meta = (t: SprintTask, inSprint: boolean) => {
    if (team && !inSprint) return [t.projectName, t.assigneeName ?? 'без исполнителя'].join(' · ');
    if (inSprint) return [t.assigneeName ?? 'без исполнителя', dueShort(t.deadlineAt, t.done)].filter(Boolean).join(' · ');
    return [t.assigneeName ?? 'без исполнителя', t.priority && PRIO[t.priority]].filter(Boolean).join(' · ');
  };
  const row = (t: SprintTask, inSprint: boolean, i: number) => {
    const isSel = sel.has(t.id);
    return (
      <div key={t.id} className={`spr-row${isSel ? ' is-sel' : ''}${inSprint && !t.assigneeId ? ' is-warn' : ''}`} draggable
        onDragStart={() => setDrag({ id: t.id, from: inSprint ? 'sprint' : 'backlog' })} onDragEnd={() => { setDrag(null); setOver(null); }}
        onDragOver={(e) => { if (scrum && d.isProductOwner && !inSprint && drag?.from === 'backlog') e.preventDefault(); }}
        onDrop={(e) => { if (scrum && d.isProductOwner && !inSprint) { e.stopPropagation(); drop('backlog', t.id); } }}
        title={inSprint && !t.assigneeId ? 'В спринте без исполнителя — назначьте' : undefined}>
        {!inSprint && scrum && <span className="spr-handle" aria-hidden="true">⠿ {i + 1}</span>}
        {!inSprint && !scrum && <label className="spr-check"><input type="checkbox" checked={isSel} onChange={() => toggle(t.id)} aria-label={`Выбрать «${t.title}»`} /></label>}
        {scrum ? <span className={`spr-num${t.points == null && !t.retro ? ' q' : ''}`} title={t.retro ? 'Вывод прошлого спринта — оценка не нужна' : byPoints ? 'Оценка' : undefined}>{t.points ?? (t.retro ? '–' : '?')}</span>
          : inSprint ? <span className="spr-num">{d.sprint.number}</span> : null}
        {team && inSprint && <span className="spr-proj">{t.projectName}</span>}
        <button type="button" className="spr-row-t" onClick={() => onOpenTask(t.projectId, t.id)} title="Открыть задачу">{t.title}</button>
        {/* п. 12.2: в бэклоге продукта видны и готовность, и исполнитель */}
        {scrum && !inSprint && t.readiness && <span className={`spr-ready ${READY[t.readiness][1]}`}>{READY[t.readiness][0]}</span>}
        <span className="spr-row-m">{meta(t, inSprint)}</span>
        {scrum && !inSprint && <label className="spr-check"><input type="checkbox" checked={isSel} onChange={() => toggle(t.id)} aria-label={`Выбрать «${t.title}»`} /></label>}
        {inSprint && <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" title="Убрать из спринта" aria-label={`Убрать «${t.title}» из спринта`} onClick={() => void toBacklog([t.id])}>×</button>}
      </div>
    );
  };
  const poName = users.find((u) => u.id === d.space.productOwnerId)?.name;

  const backlogCard = (
    <section className={`spr-card${over === 'backlog' ? ' is-over' : ''}`}
      onDragOver={(e) => { if (drag?.from === 'sprint') { e.preventDefault(); setOver('backlog'); } }} onDragLeave={() => setOver(null)} onDrop={() => drop('backlog')}>
      <div className="spr-card-h">
        <span>{scrum ? <Term k="backlog">Бэклог продукта</Term> : 'Задачи без спринта'}</span>
        <span className="dim">{scrum ? (poName ? `порядок задаёт ${poName} (владелец продукта)` : 'порядок задаёт владелец продукта') : `${backlog.length} ${plural(backlog.length, 'задача', 'задачи', 'задач')}`}</span>
      </div>
      <div className="spr-list">
        {backlog.map((t, i) => row(t, false, i))}
        {!backlog.length && <div className="spr-empty">Открытых задач без спринта нет.</div>}
      </div>
      {sel.size > 0 && (
        <div className="spr-bulk" role="toolbar" aria-label="Массовые действия">
          <span>Выбрано {sel.size}</span>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy} onClick={() => void toSprint([...sel])}>→ В {d.sprint.name}</button>
          <Select ariaLabel="Исполнитель" size="sm" value="" onValueChange={(v) => void run(() => sprintsApi.bulk(d.sprint.id, { taskIds: [...sel], assigneeId: v || null }))}
            options={[{ value: '', label: 'Исполнитель' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} />
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy} onClick={() => void run(() => sprintsApi.bulk(d.sprint.id, { taskIds: [...sel], deadline: 'sprint_end' }))}>Срок до {dowShort(`${d.sprint.endsOn}T12:00:00`)}</button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setSel(new Set())}>Снять</button>
        </div>
      )}
    </section>
  );

  const botCard = bot && (
    <section className="spr-card spr-bot" aria-label="QEVO-бот">
      <div className="spr-card-h"><span>QEVO-бот</span><button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setBot(null)} aria-label="Закрыть">×</button></div>
      <div className="spr-bot-q">Спланируй {d.sprint.name.replace(/^С/, 'с')}{d.sprint.goal ? ` под цель «${d.sprint.goal}»` : ''}</div>
      {bot === 'loading' ? <div className="spr-bot-a dim">Подбираю задачи по цели, приоритетам и темпу команды…</div> : (<>
        <div className="spr-bot-a">
          <b>QEVO-бот</b>{'\n'}{bot.text.split('\n')[0]}{'\n\n'}
          {(showList ? bot.items : bot.items.slice(0, 4)).map((x, i) => `${i + 1}. ${x.title}${x.assigneeName ? ` · ${x.assigneeName}` : ''}${x.due ? ` · ${x.due}` : ''}`).join('\n')}
          {!showList && bot.items.length > 4 ? `\n... ещё ${bot.items.length - 4}` : ''}
          {bot.text.split('\n').slice(1).length ? `\n\n${bot.text.split('\n').slice(1).join('\n')}` : ''}
        </div>
        <div className="spr-inline">
          <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || !bot.items.length} onClick={() => void run(async () => { await sprintsApi.addTasks(d.sprint.id, bot.items.map((x) => x.id)); setBot(null); })}>Добавить все {bot.items.length}</button>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => setShowList((x) => !x)}>{showList ? 'Свернуть список' : 'Показать список'}</button>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => { setSel(new Set(bot.items.map((x) => x.id))); setBot(null); }}>Изменить</button>
        </div>
      </>)}
    </section>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {d.load.length > 0 && (
        <div className="spr-load">
          {d.load.map((l) => (
            <div key={l.userId} className="spr-load-i">
              {/* баг 3: velocity ещё нет (не было завершённых спринтов с очками) — без «16 из 0» */}
              {l.capacity == null ? (<>
                <div>{l.name} · <b>{l.planned}</b> {plural(l.planned, 'очко', 'очка', 'очков')}</div>
                <div className="spr-bar spr-tone-ok"><span style={{ width: '0%' }} /></div>
                <div className="dim" style={{ fontSize: 13 }}>{d.closedSprints ? 'в завершённых спринтах очков не закрыто — скорость команды пока 0' : 'скорость команды появится после первого завершённого спринта'}</div>
              </>) : (<>
                <div>{l.name} · <b>{l.planned} из {l.capacity}</b> {byPoints ? plural(l.capacity, 'очка', 'очков', 'очков') : plural(l.capacity, 'задачи', 'задач', 'задач')}</div>
                <div className={`spr-bar spr-tone-${l.tone}`}><span style={{ width: `${Math.min(100, Math.round((l.planned / Math.max(1, l.capacity)) * 100))}%` }} /></div>
                <div className={l.tone === 'over' ? 'spr-over' : 'dim'} style={{ fontSize: 13 }}>
                  {l.tone === 'over' ? `перегруз на ${l.over} ${byPoints ? plural(l.over, 'очко', 'очка', 'очков') : plural(l.over, 'задачу', 'задачи', 'задач')}` : l.tone === 'full' ? 'загружен полностью' : byPoints ? `обычно закрывает ${l.capacity} за спринт` : `темп ${l.capacity} в неделю`}
                </div>
              </>)}
            </div>
          ))}
        </div>
      )}
      {team && projects.length > 1 && (
        <div className="spr-inline"><span className="dim">Проект:</span>
          <Select ariaLabel="Фильтр по проектам" size="sm" value={projFilter} onValueChange={setProjFilter} options={[{ value: '', label: 'Все проекты' }, ...projects.map(([id, name]) => ({ value: id, label: name }))]} />
        </div>
      )}
      {err && <div className="error-text">{err}</div>}
      {/* 01.12 (п. 2): ответ бота — над бэклогом и спринтом, а не вместо бэклога */}
      {bot ? botCard : null}
      <div className="spr-grid2">
        {backlogCard}
        <section className={`spr-card${over === 'sprint' ? ' is-over' : ''}`} style={{ borderColor: 'var(--accent)' }}
          onDragOver={(e) => { if (drag?.from === 'backlog') { e.preventDefault(); setOver('sprint'); } }} onDragLeave={() => setOver(null)} onDrop={() => drop('sprint')}>
          <div className="spr-card-h">
            <span>{sprintLabel(d.sprint)}{statusTag(d.sprint.status)}</span>
            <span className="dim">{!d.tasks.length ? 'пусто' : byPoints ? `${total} ${plural(total, 'очко', 'очка', 'очков')} · ${d.velocity != null ? `скорость команды ${d.velocity}` : 'скорость команды — после первого спринта'}` : `${total} ${plural(total, 'задача', 'задачи', 'задач')} · план ${d.plan}`}</span>
          </div>
          <div className="spr-list">
            {tasks.map((t, i) => row(t, true, i))}
            <div className={`spr-drop${over === 'sprint' ? ' is-over' : ''}`}>
              {/* #5197 п. 7: в спринте уже есть задачи с «?» (добавлены до режима очков) — говорим о них, а не правило */}
              {scrum && byPoints
                ? (noEstimate ? `Без оценки в спринте: ${noEstimate} — оцените их, новые без оценки не добавляются` : 'Задачи без оценки в спринт не добавляются')
                : d.tasks.length ? 'Перетащите сюда задачи без спринта' : 'Перетащите сюда задачи или попросите QEVO-бота'}
            </div>
            {/* баг 5: кнопка — только у пустого спринта; пока бот думает, бэклог остаётся на месте */}
            {!bot && !d.tasks.length && <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => void propose()}>✨ Предложить состав</button>}
          </div>
        </section>
      </div>
      {scrum && byPoints && <div className="spr-note">Оценка ставится в карточке задачи, в поле «Оценка» рядом с полем «Спринт», или голосом: «оценка 5».</div>}
    </div>
  );
}
