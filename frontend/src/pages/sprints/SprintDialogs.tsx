import { useEffect, useState } from 'react';
import { ApiError } from '../../lib/api';
import { confirmAction, Dialog } from '../../components/ui/dialog';
import { Select } from '../../components/ui/select';
import { en, IS_EN } from '../../lib/locale';
import { NamePick, Term } from './SprintHelp';
import { longRange, Retro, Space, SprintDetail, sprintNameFrom, sprintsApi } from './sprints-api';

type User = { id: string; name: string };
const nextMonday = (from: string) => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

/** Окно «Новый спринт» (п. 1): название, даты, цель. Ключевые результаты — по кнопке «+ результат» (#5732 п. 1). */
export function NewSprintDialog({ space, lastEnd, count = 0, users, onClose, onCreated }: {
  space: Space; lastEnd: string | null; count?: number; users: User[]; onClose: () => void; onCreated: (id: string) => void;
}) {
  // даты по настройкам: следующий день старта после последнего спринта
  const start = (() => {
    let d = new Date(`${lastEnd ? nextMonday(lastEnd) : new Date().toISOString().slice(0, 10)}T12:00:00Z`);
    while (((d.getUTCDay() + 6) % 7) + 1 !== space.startDow) d = new Date(d.getTime() + 86_400_000);
    return d.toISOString().slice(0, 10);
  })();
  const end = (() => { const d = new Date(`${start}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + space.durationWeeks * 7 - (space.startDow === 1 ? 3 : 1)); return d.toISOString().slice(0, 10); })();
  const week = (() => { const x = new Date(`${start}T12:00:00Z`); const day = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - day + 3); const f = new Date(Date.UTC(x.getUTCFullYear(), 0, 4)); return 1 + Math.round(((x.getTime() - f.getTime()) / 86_400_000 - 3 + ((f.getUTCDay() + 6) % 7)) / 7); })();
  const [name, setName] = useState(sprintNameFrom(space.nameTemplate, { week, seq: count + 1, start, end }));
  const [startsOn, setStartsOn] = useState(start);
  const [endsOn, setEndsOn] = useState(end);
  const [goal, setGoal] = useState('');
  const [krs, setKrs] = useState<{ title: string; ownerId: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await sprintsApi.create(space.id, { name, startsOn, endsOn, goal, keyResults: krs.filter((k) => k.title.trim()).map((k) => ({ title: k.title, ownerId: k.ownerId || null })) });
      onCreated(r.id);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось создать'); } finally { setBusy(false); }
  };
  /*
    01.12 (п. 7): клик мимо окна или Esc закрывали его и теряли цель и ключевые результаты.
    Есть введённое — спрашиваем «Закрыть без сохранения?»; пустое окно закрывается сразу.
  */
  const dirty = !!goal.trim() || krs.some((k) => k.title.trim());
  const tryClose = async () => {
    if (dirty && !(await confirmAction({ title: 'Закрыть без сохранения?', description: 'Цель и ключевые результаты пропадут.', confirmLabel: 'Закрыть', cancelLabel: 'Остаться', danger: true }))) return;
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) void tryClose(); }} title="Новый спринт" size="lg"
      footer={<><button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || !name.trim()} onClick={() => void go()}>Создать и спланировать</button>
        <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => void tryClose()}>Отмена</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <label className="dim">Название<input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} style={{ width: '100%', marginTop: 4 }} /></label>
        <div>
          <div className="dim">Даты</div>
          <div className="spr-inline" style={{ marginTop: 4 }}>
            <input className="input" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} aria-label="Начало" />
            <span>—</span>
            <input className="input" type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} aria-label="Конец" />
            <span className="dim">{longRange(startsOn, endsOn)}</span>
          </div>
        </div>
        <label className="dim">Цель спринта<input className="input" value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Например: запустить акцию «Чёрная пятница»: лендинг, 3 поста, рассылка клиентам" style={{ width: '100%', marginTop: 4 }} /></label>
        <div>
          {krs.length > 0 && <div className="dim">Ключевые результаты</div>}
          {krs.map((k, i) => (
            <div key={i} className="spr-inline" style={{ marginTop: 6 }}>
              <input type="checkbox" disabled aria-hidden="true" />
              <input className="input" autoFocus value={k.title} aria-label={`Ключевой результат ${i + 1}`} onChange={(e) => setKrs((xs) => xs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} placeholder={['Лендинг акции опубликован', '3 поста в соцсетях', 'Рассылка по базе клиентов'][i] ?? 'Результат'} style={{ flex: 1, minWidth: 200 }} />
              <Select ariaLabel={en('Ответственный', 'Owner')} size="sm" value={k.ownerId} onValueChange={(v) => setKrs((xs) => xs.map((x, j) => (j === i ? { ...x, ownerId: v } : x)))} options={[{ value: '', label: en('Ответственный', 'Owner') }, ...users.map((u) => ({ value: u.id, label: u.name }))]} />
            </div>
          ))}
          {krs.length < 6 && <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" style={{ marginTop: 6 }} onClick={() => setKrs((xs) => [...xs, { title: '', ownerId: '' }])}>+ результат</button>}
        </div>
        {err && <div className="error-text">{err}</div>}
      </div>
    </Dialog>
  );
}

const DOWS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

/** Окно ⚙ «Настройки спринтов» (п. 0 и 12.1: переключатель «Режим Scrum» и всё, что он включает). */
export function SettingsDialog({ space, users, projects, onClose, onSaved, onDisable, current }: {
  space: Space; users: User[]; projects: { id: string; name: string }[]; onClose: () => void; onSaved: (s: Space) => void; onDisable?: () => void;
  /** #5348 п. 1: открытый спринт — его название меняется здесь же (шаблон — только для следующих) */
  current?: { id: string; name: string } | null;
}) {
  const [s, setS] = useState<Space>(space);
  const [curName, setCurName] = useState(current?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (p: Partial<Space>) => setS((x) => ({ ...x, ...p }));
  // баг 12: человека с ролью нет в списке сотрудников — имя из настроек, а не номер
  const extra = Object.entries(space.names ?? {}).filter(([id]) => !users.some((u) => u.id === id)).map(([id, name]) => ({ value: id, label: name }));
  const userOpts = [{ value: '', label: 'не выбран' }, ...users.map((u) => ({ value: u.id, label: u.name || 'Без имени' })), ...extra];
  const save = async () => {
    setBusy(true); setErr('');
    try {
      if (current && curName.trim() && curName.trim() !== current.name) await sprintsApi.update(current.id, { name: curName.trim() });
      onSaved(await sprintsApi.updateSpace(space.id, s));
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); } finally { setBusy(false); }
  };
  // 01.12 (п. 6): включение Scrum длительность не трогает — раньше молча переключало на «2 недели»
  const toggleScrum = (on: boolean) => set(on && !s.scrum ? { scrum: true, scrumMasterId: s.scrumMasterId ?? s.plannerUserId } : { scrum: on });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={`Настройки спринтов · ${space.title}`} size="lg"
      footer={<><button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy} onClick={() => void save()}>Сохранить</button>
        <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onClose}>Отмена</button>
        {onDisable && <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" style={{ marginLeft: 'auto' }} onClick={onDisable}>Выключить спринты</button>}</>}>
      <div className="spr-form">
        <label><Term k="scrum">Режим Scrum</Term></label>
        <label className="spr-inline"><input type="checkbox" checked={s.scrum} onChange={(e) => toggleScrum(e.target.checked)} /> <b>{s.scrum ? 'включён' : 'выключен'}</b> <span className="dim">для команд, которые оценивают задачи и сверяются каждый день</span></label>
        {space.kind === 'team' && (<>
          <label>Название команды</label>
          <input className="input" value={s.title} onChange={(e) => set({ title: e.target.value })} />
          <label>Проекты команды</label>
          <div className="spr-inline">{projects.map((p) => (
            <label key={p.id} className="spr-inline" style={{ gap: 4 }}><input type="checkbox" checked={s.projectIds.includes(p.id)} onChange={(e) => set({ projectIds: e.target.checked ? [...s.projectIds, p.id] : s.projectIds.filter((x) => x !== p.id) })} /> {p.name}</label>
          ))}</div>
        </>)}
        <label>Длительность</label>
        <div className="spr-seg" role="group"><button type="button" aria-pressed={s.durationWeeks === 1} onClick={() => set({ durationWeeks: 1 })}>1 неделя</button><button type="button" aria-pressed={s.durationWeeks === 2} onClick={() => set({ durationWeeks: 2 })}>2 недели</button></div>
        <label>Начало спринта</label>
        <div className="spr-inline">
          <Select ariaLabel="День старта" value={String(s.startDow)} onValueChange={(x) => set({ startDow: Number(x) })} options={['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'].map((d, i) => ({ value: String(i + 1), label: d }))} />
          <input className="input" type="time" value={s.startTime} onChange={(e) => set({ startTime: e.target.value })} style={{ width: 110 }} />
        </div>
        {current && (<>
          <label>Название этого спринта</label>
          <input className="input" value={curName} maxLength={120} onChange={(e) => setCurName(e.target.value)} />
        </>)}
        <label>Название следующих спринтов</label>
        <div className="spr-inline"><NamePick value={s.nameTemplate} onChange={(v) => set({ nameTemplate: v })} /></div>
        <label>Следующий спринт</label>
        <label className="spr-inline"><input type="checkbox" checked={s.autoCreate} onChange={(e) => set({ autoCreate: e.target.checked })} /> создавать автоматически</label>
        <label>Незавершённые задачи</label>
        <div className="spr-seg" role="group">
          {(['next', 'backlog', 'ask'] as const).map((k) => <button key={k} type="button" aria-pressed={s.carryOver === k} onClick={() => set({ carryOver: k })}>{{ next: 'В следующий спринт', backlog: s.scrum ? 'В бэклог' : 'Убрать из спринта', ask: 'Спрашивать' }[k]}</button>)}
        </div>
        <label>{s.scrum ? 'Планирование (скрам-мастер)' : 'Планирование'}</label>
        <Select ariaLabel="Ответственный за планирование" value={s.plannerUserId ?? ''} onValueChange={(v) => set({ plannerUserId: v || null })} options={userOpts} />
        {s.scrum && (<>
          <label><Term k="points">Оценка задач</Term></label>
          <div className="spr-seg" role="group">
            {(['points', 'hours', 'none'] as const).map((k) => <button key={k} type="button" aria-pressed={s.estimateMode === k} onClick={() => set({ estimateMode: k })}>{{ points: 'Очки', hours: 'Часы', none: 'Без оценки' }[k]}</button>)}
          </div>
          {s.estimateMode === 'points' && (<>
            <label>Шкала</label>
            <input className="input" value={s.scale.join(' · ')} onChange={(e) => set({ scale: e.target.value.split(/[^\d]+/).map(Number).filter((n) => n > 0) })} style={{ maxWidth: 220 }} />
          </>)}
          <label><Term k="owner">Владелец продукта</Term></label>
          <div className="spr-inline"><Select ariaLabel="Владелец продукта" value={s.productOwnerId ?? ''} onValueChange={(v) => set({ productOwnerId: v || null })} options={userOpts} /><span className="dim">ведёт порядок бэклога</span></div>
          <label><Term k="master">Скрам-мастер</Term></label>
          <div className="spr-inline"><Select ariaLabel="Скрам-мастер" value={s.scrumMasterId ?? ''} onValueChange={(v) => set({ scrumMasterId: v || null })} options={userOpts} /><span className="dim">видит препятствия со стендапа</span></div>
          <label><Term k="standup">Ежедневный стендап</Term></label>
          <div className="spr-inline">
            <input type="checkbox" checked={s.standupEnabled} onChange={(e) => set({ standupEnabled: e.target.checked })} aria-label="Стендап включён" />
            <input className="input" type="time" value={s.standupTime} onChange={(e) => set({ standupTime: e.target.value })} style={{ width: 110 }} />
            <span className="spr-inline" style={{ gap: 2 }}>{DOWS.map((d, i) => (
              <label key={d} style={{ display: 'inline-flex', gap: 2, alignItems: 'center' }}><input type="checkbox" checked={s.standupDays.includes(i + 1)} onChange={(e) => set({ standupDays: e.target.checked ? [...s.standupDays, i + 1].sort() : s.standupDays.filter((x) => x !== i + 1) })} />{d}</label>
            ))}</span>
            <div className="spr-seg" role="group"><button type="button" aria-pressed={s.standupChannel === 'chat'} onClick={() => set({ standupChannel: 'chat' })}>Чат проекта</button>{!IS_EN && <button type="button" aria-pressed={s.standupChannel === 'telegram'} onClick={() => set({ standupChannel: 'telegram' })}>Telegram</button>}</div>
          </div>
          <label><Term k="review">Обзор спринта</Term></label>
          <div className="spr-inline"><input type="checkbox" checked={s.reviewEnabled} onChange={(e) => set({ reviewEnabled: e.target.checked })} aria-label="Обзор" /> в последний день, <input className="input" type="time" value={s.reviewTime} onChange={(e) => set({ reviewTime: e.target.value })} style={{ width: 110 }} /></div>
          <label><Term k="retro">Ретро</Term></label>
          <div className="spr-inline"><input type="checkbox" checked={s.retroEnabled} onChange={(e) => set({ retroEnabled: e.target.checked })} aria-label="Ретро" /> после обзора, <input className="input" type="time" value={s.retroTime} onChange={(e) => set({ retroTime: e.target.value })} style={{ width: 110 }} /></div>
        </>)}
        {/* п. 10: встречи можно создать и позже, не только в окне после включения */}
        <label>Встречи спринта</label>
        <div className="spr-inline">
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy} onClick={() => void sprintsApi.meetings(space.id).then((r) => setErr(r.created.length ? `Созданы в Календаре: ${r.created.join(', ')}` : 'Встречи уже есть в Календаре')).catch((e) => setErr(e instanceof ApiError ? e.message : 'Встречи не создались'))}>Создать в Календаре</button>
          <span className="dim">в день старта — «Планирование спринта», в последний день — «Обзор и ретро»: показать сделанное и решить, что менять</span>
        </div>
      </div>
      {err && <div className="error-text" style={{ marginTop: 10 }}>{err}</div>}
    </Dialog>
  );
}

/** Окно «Завершить Спринт 48» (п. 6): итог, перенос незавершённого, ретро от QEVO Bot. */
export function CloseDialog({ detail, onClose, onClosed }: { detail: SprintDetail; onClose: () => void; onClosed: (nextId: string | null) => void }) {
  const [p, setP] = useState<Awaited<ReturnType<typeof sprintsApi.closePreview>> | null>(null);
  const [to, setTo] = useState<'next' | 'backlog'>('next');
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [retro, setRetro] = useState<Retro>({});
  const [retroAi, setRetroAi] = useState<'loading' | 'ready' | 'fail'>('loading');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    void sprintsApi.closePreview(detail.sprint.id).then((r) => {
      setP(r); setTo(r.carryOver === 'backlog' ? 'backlog' : 'next');
      setSel(Object.fromEntries(r.unfinished.map((t) => [t.id, true])));
      if (r.retro) { setRetro(r.retro); setRetroAi('ready'); }
    }).catch((e) => setErr(e instanceof ApiError ? e.message : 'Не загрузилось'));
    void sprintsApi.retroDraft(detail.sprint.id).then((r) => { setRetro((x) => (x.helped || x.hindered || x.change ? x : r)); setRetroAi('ready'); }).catch(() => setRetroAi('fail'));
  }, [detail.sprint.id]);
  const go = async () => {
    if (!p) return;
    setBusy(true); setErr('');
    try {
      const moves = p.unfinished.map((t) => ({ taskId: t.id, to: (sel[t.id] ? to : (to === 'next' ? 'backlog' : 'next')) as 'next' | 'backlog' }));
      const r = await sprintsApi.close(detail.sprint.id, { moves, retro, startNext: true });
      onClosed(r.nextId);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось завершить'); } finally { setBusy(false); }
  };
  const nextNum = p?.nextName ?? 'следующий спринт';
  // слова Scrum — только в режиме Scrum (#5660 п. 7)
  const out = detail.space.scrum ? 'бэклог' : 'без спринта';
  const conclusions = p ? p.unfinished.filter((t) => t.retro).length : 0;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} title={`Завершить ${detail.sprint.name}`} size="lg"
      footer={<><button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || !p} onClick={() => void go()}>{`Завершить и начать ${nextNum}`}</button>
        <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onClose}>Отмена</button></>}>
      {!p ? <div className="dim">{err || 'Считаю итоги…'}</div> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="spr-grid4" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            <div className="spr-kpi"><b>{p.done}</b><span>сделано из {p.total}</span></div>
            <div className="spr-kpi"><b>{p.notDone}</b><span>не сделано{conclusions ? `, из них выводы прошлых спринтов: ${conclusions}` : ''}</span></div>
            <div className={`spr-kpi${p.keyResults.total && p.keyResults.done === p.keyResults.total ? ' good' : ''}`}><b>{p.keyResults.done} из {p.keyResults.total}</b><span>ключевых результатов</span></div>
          </div>
          {p.unfinished.length > 0 && (<>
            <div className="dim">Незавершённые задачи</div>
            <div className="spr-list">
              {p.unfinished.map((t) => (
                <label key={t.id} className={`spr-row${sel[t.id] ? ' is-sel' : ''}`} style={{ cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!sel[t.id]} onChange={(e) => setSel((x) => ({ ...x, [t.id]: e.target.checked }))} />
                  <span className="spr-row-t">{t.title}{t.assigneeName ? ` · ${t.assigneeName}` : ''}</span>
                  <span className="spr-row-m">→ {sel[t.id] ? (to === 'next' ? nextNum : out) : (to === 'next' ? out : nextNum)}</span>
                </label>
              ))}
            </div>
            <div className="spr-inline"><span className="dim">Куда перенести отмеченные:</span>
              <div className="spr-seg" role="group"><button type="button" aria-pressed={to === 'next'} onClick={() => setTo('next')}>В {nextNum}</button><button type="button" aria-pressed={to === 'backlog'} onClick={() => setTo('backlog')}>{detail.space.scrum ? 'В бэклог' : 'Убрать из спринта'}</button></div>
            </div>
          </>)}
          {/* 01.12 (п. 14): черновик идёт до минуты — индикатор виден, писать своё можно сразу */}
          <div className="dim spr-inline">
            {retroAi === 'loading' ? <><span className="spinner spr-spin" aria-hidden="true" /><span role="status">QEVO-бот готовит выводы по задачам, чатам и созвонам спринта — обычно до минуты. Можно писать свои, не дожидаясь.</span></>
              : retroAi === 'fail' ? 'Выводы не получились — напишите своими словами.'
                : 'Выводы спринта — черновик QEVO-бота по чатам и созвонам, можно править.'}
          </div>
          <div className="spr-retro" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label><b>Что помогло:</b><textarea className="input" value={retro.helped ?? ''} onChange={(e) => setRetro((r) => ({ ...r, helped: e.target.value }))} /></label>
            <label><b>Что мешало:</b><textarea className="input" value={retro.hindered ?? ''} onChange={(e) => setRetro((r) => ({ ...r, hindered: e.target.value }))} /></label>
            <label><b>Что меняем:</b><textarea className="input" value={retro.change ?? ''} onChange={(e) => setRetro((r) => ({ ...r, change: e.target.value }))} /></label>
          </div>
          {retro.change?.trim() && <div className="spr-note">«Что меняем» станет задачей в {nextNum}. Если такая уже есть и не закрыта, второй не будет.</div>}
          {err && <div className="error-text">{err}</div>}
        </div>
      )}
    </Dialog>
  );
}
