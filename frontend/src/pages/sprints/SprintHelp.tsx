import { useState } from 'react';
import { ApiError } from '../../lib/api';
import { Select } from '../../components/ui/select';
import { en } from '../../lib/locale';
import { SprintDetail, sprintsApi } from './sprints-api';

/** Слова Scrum простыми словами (#5660 п. 7): без режима Scrum их на экране нет, с ним — пояснение по нажатию. */
const WORDS = {
  scrum: 'Scrum — способ работать спринтами, где у задач есть оценка, у людей — роли, а каждый день команда коротко сверяется.',
  points: 'Очки (story points) — насколько задача большая по сравнению с другими. Это не часы: 5 примерно вдвое больше, чем 2–3.',
  velocity: 'Скорость команды (velocity) — сколько очков команда в среднем закрывает за спринт. По ней видно, сколько брать в следующий.',
  backlog: 'Бэклог — задачи, которые ещё не взяли в спринт, по порядку важности.',
  owner: 'Владелец продукта решает, что важнее, и держит задачи в нужном порядке.',
  master: 'Скрам-мастер следит, чтобы команде ничего не мешало, и видит препятствия.',
  standup: 'Стендап — короткий ежедневный ответ: что сделано вчера, что сегодня, что мешает. Черновик готовит QEVO-бот.',
  review: 'Обзор — в конце спринта показать сделанное заказчику или коллегам.',
  retro: 'Ретро — в конце спринта решить, что помогло, что мешало и что меняем в следующем.',
} as const;

/** Слово с пояснением по нажатию. */
export function Term({ k, children }: { k: keyof typeof WORDS; children: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="spr-term">
      <button type="button" aria-expanded={open} title={WORDS[k]} onClick={(e) => { e.preventDefault(); setOpen((x) => !x); }}>{children}</button>
      {open && <span className="spr-term-note" role="note">{WORDS[k]}</span>}
    </span>
  );
}

/** Одна фраза пользы и «Как это работает» — вместо перечня настроек (#5660 п. 6). */
export function HowItWorks() {
  const [open, setOpen] = useState(false);
  return (
    <div className="spr-how">
      <span>Спринт — одна или две недели с одной целью: сразу видно, что команда успевает, а что нет.</span>{' '}
      <button type="button" className="spr-link" aria-expanded={open} onClick={() => setOpen((x) => !x)}>Как это работает</button>
      {open && (
        <ol>
          <li>Задаёте цель и выбираете задачи на неделю.</li>
          <li>Команда работает как обычно — доска проекта не меняется.</li>
          <li>В конце видно, что сделано. Незаконченное переходит дальше, следующий спринт создаётся сам.</li>
        </ol>
      )}
    </div>
  );
}

/** Цели ещё нет, и этот человек может её задать: тогда про цель говорит только блок «Начните с цели» (#5732 п. 2). */
export const needsGoal = (d: SprintDetail): boolean => !d.sprint.goal && d.sprint.status !== 'closed' && !!d.canManage;

/** Спринт без цели: первое, что предлагает экран, — задать её (#5660 п. 8). */
export function GoalFirst({ d, onSaved }: { d: SprintDetail; onSaved: () => void }) {
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!needsGoal(d)) return null;
  const save = async () => {
    setBusy(true); setErr('');
    try { await sprintsApi.update(d.sprint.id, { goal: goal.trim() }); onSaved(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); } finally { setBusy(false); }
  };
  return (
    <form className="spr-card spr-goal-first" onSubmit={(e) => { e.preventDefault(); if (goal.trim()) void save(); }}>
      <label htmlFor="spr-goal-first"><b>Начните с цели</b><span className="dim">Одной фразой: что изменится к концу спринта</span></label>
      <input id="spr-goal-first" className="input" value={goal} maxLength={300} placeholder="Например: запустить лендинг" onChange={(e) => setGoal(e.target.value)} />
      <button type="submit" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || !goal.trim()}>Задать цель</button>
      {err && <span className="error-text" role="alert">{err}</span>}
    </form>
  );
}

const NAMES = () => [
  { value: en('Спринт {номер недели}', 'Sprint {week}'), label: 'С номером недели' },
  { value: en('Спринт {n}', 'Sprint {n}'), label: 'По порядку: 1, 2, 3' },
  { value: en('Спринт {n}, {даты}', 'Sprint {n}, {dates}'), label: 'По порядку и с датами' },
];

/** Как называть спринты — выбором, без фигурных скобок (#5660 п. 5). Своё название — обычным текстом. */
export function NamePick({ value, onChange }: { value: string; onChange: (tpl: string) => void }) {
  const list = NAMES();
  const [own, setOwn] = useState(!list.some((n) => n.value === value));
  const plain = value.replace(/\s*\{[^}]*\}/g, '').trim();
  return (
    <>
      <Select ariaLabel="Как называть спринты" value={own ? 'own' : value} onValueChange={(v) => { setOwn(v === 'own'); if (v !== 'own') onChange(v); }}
        options={[...list, { value: 'own', label: 'Своё название' }]} />
      {own && <input className="input" value={plain} maxLength={60} aria-label="Своё название" placeholder="Например: Неделя запуска" onChange={(e) => onChange(`${e.target.value.replace(/[{}]/g, '')} {n}`)} style={{ maxWidth: 220 }} />}
    </>
  );
}
