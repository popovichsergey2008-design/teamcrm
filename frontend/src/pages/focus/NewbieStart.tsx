import { FormEvent, useState } from 'react';
import { Icon } from '../../components/Icon';
import { InviteTeamDialog } from '../../components/InviteTeamDialog';
import { PROJECTS_CHANGED } from '../../components/ProjectsNav';
import { nameSuggestions, SPHERES, taskSuggestions, type Sphere } from '../../components/welcome/phrase';
import { api, ApiError, request } from '../../lib/api';
import { newbieDone } from '../../lib/newbie';
import { saveNewbieStart, useNewbieStart, type NewbieState } from '../../lib/newbie-start';
import { fromZonedInput } from '../../lib/app-tz';
import { chipDate } from '../../lib/auto-task';
import { navigate, type Section } from '../../lib/router';
import { toastSaved } from '../../lib/notifications';
import { restartTour } from '../../lib/tour';
import { useAuth } from '../../state/auth';
import './newbie-start.css';

/** Проект, который заводим вместе с первой задачей; на втором шаге он получает своё имя. */
const FIRST = { name: 'Первый проект', description: 'Ваш первый проект в QEVO.' };

/**
 * #5325, #5594: первый вход — одно короткое знакомство на три шага: задача, проект, коллега.
 * Задача одна и та же до конца: на втором шаге её проект получает имя и этапы, второй проект
 * не появляется. Шаг и ответы помним (lib/newbie-start). Обзор разделов, созвон и ИИ-агент —
 * по желанию, ссылками внизу; сами поверх ничего не открывается.
 */
export function NewbieStart() {
  const { user } = useAuth();
  const s = useNewbieStart();
  const manager = user?.role === 'owner' || user?.role === 'manager';
  const step = s?.step ?? 1;
  const [sphere, setSphere] = useState<{ key: Sphere; text?: string } | null>(s?.sphere ? { key: s.sphere, text: s.sphereText } : null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const finish = (st: NewbieState) => {
    saveNewbieStart(null);
    toastSaved('Готово — можно работать', `Ваша первая задача — на доске проекта «${st.projectName}».`);
    navigate({ section: 'projects', projectId: st.projectId });
  };
  const run = async (what: () => Promise<void>, fail: string) => {
    setBusy(true); setErr('');
    try { await what(); } catch (x) { setErr(x instanceof ApiError ? x.message : fail); } finally { setBusy(false); }
  };

  return (
    <section className="fp-card nb-card" aria-label="Знакомство с QEVO" data-newbie-start>
      {/* пока знакомимся, поверх ничего не открываем */}
      <i data-tour-hold hidden />
      <div className="nb-head">
        <span className="nb-mark" aria-hidden="true"><Icon name="sparkles" size={18} /></span>
        <div>
          <div className="nb-step">
            <b>QEVO-бот</b>
            {manager && <span className="dim" aria-live="polite">Шаг {step} из 3</span>}
          </div>
          <div>
            {step === 1 && 'Привет! Давайте начнём с первой задачи. Напишите, что нужно сделать, — я заведу её на вас.'}
            {step === 2 && s && <>Задача «{s.title}» поставлена. В каком проекте она будет?</>}
            {step === 3 && s && <>Проект «{s.projectName}» готов, задача в нём. Работаете с кем-то вместе?</>}
          </div>
        </div>
      </div>
      {step === 1 && <TaskStep manager={manager} userId={user?.id ? String(user.id) : undefined} sphere={sphere} onSphere={setSphere} busy={busy} run={run} />}
      {step === 2 && s && <ProjectStep s={s} sphere={sphere} onSphere={setSphere} busy={busy} run={run} />}
      {step === 3 && s && <PeopleStep s={s} busy={busy} onDone={() => finish(s)} />}
      {err && <div role="alert" className="error-text">{err}</div>}
      {step === 1 && (
        <div className="nb-more dim">
          По желанию:
          <button type="button" onClick={restartTour}>обзор разделов</button>
          <button type="button" onClick={() => navigate('/onboarding/ai-call?from=newbie')}>созвон с ИИ</button>
          <button type="button" onClick={() => navigate({ section: 'agent' as Section })}>как работает ИИ-агент</button>
        </div>
      )}
    </section>
  );
}

type Run = (what: () => Promise<void>, fail: string) => Promise<void>;
type Pick = { key: Sphere; text?: string } | null;

/** Сфера: четыре кнопки и «Своё» — от неё зависят примеры, названия и направления работы. */
function SpherePick({ value, onChange }: { value: Pick; onChange: (v: Pick) => void }) {
  const [own, setOwn] = useState(value?.text ?? '');
  const [writing, setWriting] = useState(!!value?.text);
  const said = async () => {
    const text = own.trim();
    if (!text) return;
    const r = await request<{ sphere: Sphere }>('POST', '/onboarding/starter/answer', { step: 'sphere', text }).catch(() => ({ sphere: 'custom' as Sphere }));
    onChange({ key: r.sphere, text });
  };
  return (
    <div className="nb-field" role="group" aria-label="Чем занимаетесь?">
      <span className="dim">Чем занимаетесь?</span>
      <div className="nb-chips">
        {SPHERES.map((x) => {
          const on = value?.key === x.key && !value.text;
          return <button key={x.key} type="button" className={`nb-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => { setWriting(false); onChange({ key: x.key }); }}>{x.label}</button>;
        })}
        {writing
          ? <input className="input nb-own" autoFocus={!value?.text} value={own} maxLength={80} placeholder="Например: кофейня" aria-label="Своя сфера"
            onChange={(e) => setOwn(e.target.value)} onBlur={() => void said()}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void said(); } }} />
          : <button type="button" className="nb-chip" onClick={() => setWriting(true)}>Своё…</button>}
      </div>
    </div>
  );
}

function TaskStep({ manager, userId, sphere, onSphere, busy, run }: {
  manager: boolean; userId?: string; sphere: Pick; onSphere: (v: Pick) => void; busy: boolean; run: Run;
}) {
  const [text, setText] = useState('');
  /** Срок во фразе не назван или непонятен — спрашиваем одним нажатием, а не оставляем пустым молча. */
  const [ask, setAsk] = useState<{ title: string; unclear: boolean } | null>(null);
  const examples = taskSuggestions(sphere?.key ?? 'custom');
  const day = (key: 'today' | 'tomorrow' | 'week') => fromZonedInput(`${chipDate(key, new Date())}T${key === 'today' && new Date().getHours() >= 18 ? '23:59' : '18:00'}`).toISOString();

  /** due: undefined — срок ещё не выясняли, null — «Без срока». */
  const create = (due?: string | null) => {
    const title = text.trim();
    if (!title) { setText(examples[0]); return; }
    void run(async () => {
      const projects = await api.listProjects().catch(() => [] as { id: string; name: string }[]);
      const project = projects[0] ?? await api.createProject(FIRST);
      const projectId = String(project.id);
      // #5592 п. 1: срок — как написал человек («до пятницы», «завтра в 10»); в названии остаётся само дело
      const heard = await api.autoAssign({ title: title.slice(0, 250), projectId }).catch(() => null);
      const name = (heard?.title || title).slice(0, 250);
      const said = heard?.deadlineAt ?? (heard?.deadline ? fromZonedInput(`${heard.deadline}T18:00`).toISOString() : null);
      if (due === undefined && !said) { setAsk({ title: name, unclear: !!heard?.deadlineUnclear }); return; }
      const task = await api.createTask({ projectId, title: name, assigneeId: userId, deadlineAt: (due === undefined ? said : due) ?? undefined });
      if (manager) {
        saveNewbieStart({ step: 2, taskId: String(task.id), title: name, projectId, projectName: project.name, sphere: sphere?.key, sphereText: sphere?.text });
        newbieDone();
      } else {
        // проекты и приглашения — дело руководителя: сотруднику сразу его задача
        newbieDone();
        toastSaved('Первая задача создана', 'Она уже на доске проекта.');
        navigate({ section: 'projects', projectId, taskId: String(task.id) });
      }
    }, 'Не получилось создать задачу — попробуйте ещё раз');
  };

  return (
    <form className="nb-form" onSubmit={(e: FormEvent) => { e.preventDefault(); create(); }}>
      {manager && <SpherePick value={sphere} onChange={onSphere} />}
      <input className="input" value={text} onChange={(e) => { setText(e.target.value); setAsk(null); }} maxLength={250}
        placeholder={`Например: ${examples[0].toLowerCase()}`} aria-label="Первая задача" />
      <div className="nb-chips">
        {examples.map((x) => <button key={x} type="button" className="nb-chip" onClick={() => { setText(x); setAsk(null); }}>{x}</button>)}
      </div>
      {ask ? (
        <div role="group" aria-label="К какому сроку?" className="nb-field">
          <div><b>К какому сроку?</b> <span className="dim">{ask.unclear ? 'Время в тексте не понял — выберите:' : `«${ask.title}»`}</span></div>
          <div className="nb-chips">
            <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy} onClick={() => create(day('today'))}>Сегодня</button>
            <button type="button" className="ui-btn ui-btn-outline ui-btn-md" disabled={busy} onClick={() => create(day('tomorrow'))}>Завтра</button>
            <button type="button" className="ui-btn ui-btn-outline ui-btn-md" disabled={busy} onClick={() => create(day('week'))}>Через неделю</button>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" disabled={busy} onClick={() => create(null)}>Без срока</button>
          </div>
        </div>
      ) : (
        <div><button type="submit" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy}><Icon name="plus" size={15} /> Создать первую задачу</button></div>
      )}
    </form>
  );
}

function ProjectStep({ s, sphere, onSphere, busy, run }: { s: NewbieState; sphere: Pick; onSphere: (v: Pick) => void; busy: boolean; run: Run }) {
  const [name, setName] = useState(s.projectName === FIRST.name ? '' : s.projectName);
  const pick = (v: Pick) => { onSphere(v); saveNewbieStart({ ...s, sphere: v?.key, sphereText: v?.text }); };
  const build = () => void run(async () => {
    const r = await request<{ projectId: string; name: string }>('POST', '/onboarding/starter', {
      sphere: sphere?.key ?? 'custom', sphereText: sphere?.text, name: name.trim(), team: false, taskId: s.taskId,
    });
    window.dispatchEvent(new Event(PROJECTS_CHANGED));
    saveNewbieStart({ ...s, step: 3, projectId: r.projectId, projectName: r.name, ours: true, sphere: sphere?.key, sphereText: sphere?.text });
  }, 'Не получилось сохранить проект — попробуйте ещё раз');
  return (
    <form className="nb-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) build(); }}>
      <SpherePick value={sphere} onChange={pick} />
      <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="Название проекта" aria-label="Название проекта" />
      <div className="nb-chips">
        {nameSuggestions(sphere?.key ?? 'custom').map((x) => <button key={x} type="button" className={`nb-chip${x === name ? ' on' : ''}`} onClick={() => setName(x)}>{x}</button>)}
      </div>
      <div className="nb-chips">
        <button type="submit" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || !name.trim()}>Дальше</button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" disabled={busy} onClick={() => saveNewbieStart({ ...s, step: 3 })}>Оставить «{s.projectName}»</button>
      </div>
    </form>
  );
}

function PeopleStep({ s, busy, onDone }: { s: NewbieState; busy: boolean; onDone: () => void }) {
  const [invite, setInvite] = useState(false);
  const [sent, setSent] = useState(false);
  /** Позвали коллег — в нашем проекте появляется этап «На проверке». Не вышло — не беда. */
  const invited = () => {
    setSent(true);
    if (s.ours) void request('POST', '/onboarding/starter', { sphere: s.sphere ?? 'custom', sphereText: s.sphereText, name: s.projectName, team: true, projectId: s.projectId }).catch(() => undefined);
  };
  return (
    <div className="nb-chips">
      <button type="button" className={`ui-btn ${sent ? 'ui-btn-outline' : 'ui-btn-primary'} ui-btn-md`} disabled={busy} onClick={() => setInvite(true)}><Icon name="user-plus" size={15} /> Пригласить коллегу</button>
      <button type="button" className={`ui-btn ${sent ? 'ui-btn-primary' : 'ui-btn-ghost'} ui-btn-md`} disabled={busy} onClick={onDone}>{sent ? 'К моей задаче' : 'Пока один — к моей задаче'}</button>
      {invite && <InviteTeamDialog onClose={() => setInvite(false)} onDone={invited} />}
    </div>
  );
}
