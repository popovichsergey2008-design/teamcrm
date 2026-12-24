import { FormEvent, useState } from 'react';
import { Icon } from '../../components/Icon';
import { InviteTeamDialog } from '../../components/InviteTeamDialog';
import { NEW_PROJECT_FOCUS } from '../../components/ProjectsNav';
import { api, ApiError } from '../../lib/api';
import { newbieDone } from '../../lib/newbie';
import { fromZonedInput } from '../../lib/app-tz';
import { chipDate } from '../../lib/auto-task';
import { navigate, type Section } from '../../lib/router';
import { toastSaved } from '../../lib/notifications';
import { useAuth } from '../../state/auth';

/** Примеры первой задачи: одно нажатие — и текст в поле. */
const EXAMPLES = [
  'Подготовить коммерческое предложение для клиента',
  'Созвониться с подрядчиком и согласовать сроки',
  'Составить план работ на неделю',
];

/**
 * #5325, п. 1 и #5326: первый экран нового пространства — один блок QEVO-бота наверху, без
 * прокрутки. Главное действие — «Создать первую задачу» с примером; рядом — первый проект,
 * первый созвон с ИИ, коллеги и пример работы ИИ-агента. Пункты «Фокуса дня», слайды и
 * обучение ждут, пока не появится первая задача (lib/newbie).
 */
export function NewbieStart() {
  const { user } = useAuth();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [invite, setInvite] = useState(false);
  const manager = user?.role === 'owner' || user?.role === 'manager';

  /** Срок во фразе не назван или непонятен — спрашиваем одним нажатием, а не оставляем пустым молча. */
  const [ask, setAsk] = useState<{ title: string; unclear: boolean } | null>(null);
  const day = (key: 'today' | 'tomorrow' | 'week') => fromZonedInput(`${chipDate(key, new Date())}T${key === 'today' && new Date().getHours() >= 18 ? '23:59' : '18:00'}`).toISOString();

  /** due: undefined — срок ещё не выясняли, null — «Без срока». */
  const create = async (e?: FormEvent, due?: string | null) => {
    e?.preventDefault();
    const title = text.trim();
    if (!title) { setText(EXAMPLES[0]); return; }
    setBusy(true); setErr('');
    try {
      // проект: первый из имеющихся, а если их нет — «Первый проект»
      const projects = await api.listProjects().catch(() => [] as { id: string }[]);
      const projectId = projects[0]?.id ?? (await api.createProject({ name: 'Первый проект', description: 'Ваш первый проект в QEVO.' })).id;
      // #5592 п. 1: срок — как написал человек («до пятницы», «завтра в 10»); в названии остаётся само дело
      const heard = await api.autoAssign({ title: title.slice(0, 250), projectId: String(projectId) }).catch(() => null);
      const name = (heard?.title || title).slice(0, 250);
      const said = heard?.deadlineAt ?? (heard?.deadline ? fromZonedInput(`${heard.deadline}T18:00`).toISOString() : null);
      if (due === undefined && !said) { setAsk({ title: name, unclear: !!heard?.deadlineUnclear }); return; }
      const task = await api.createTask({
        projectId: String(projectId), title: name, assigneeId: user?.id ? String(user.id) : undefined,
        deadlineAt: (due === undefined ? said : due) ?? undefined,
      });
      newbieDone();
      toastSaved('Первая задача создана', 'Она уже на доске проекта. Завтра утром QEVO соберёт по задачам ваш «Фокус дня».');
      navigate({ section: 'projects', projectId: String(projectId), taskId: String(task.id) });
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : 'Не получилось создать задачу — попробуйте ещё раз');
    } finally { setBusy(false); }
  };

  const chip: React.CSSProperties = { border: '1px dashed var(--border)', borderRadius: 999, padding: '3px 10px', background: 'transparent', color: 'var(--text-dim, inherit)', fontSize: 12, cursor: 'pointer' };
  return (
    <section className="fp-card" aria-label="Начало работы с QEVO" data-newbie-start
      style={{ border: '1px solid var(--accent)', display: 'grid', gap: 12 }}>
      {/* слайды и обучение ждут первой задачи — не поверх этого блока */}
      <i data-tour-hold hidden />
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <span aria-hidden="true" style={{ flex: '0 0 auto', width: 36, height: 36, borderRadius: 10, display: 'grid', placeItems: 'center', background: 'var(--accent-soft, rgba(37,99,235,.12))', color: 'var(--accent)' }}>
          <Icon name="sparkles" size={18} />
        </span>
        <div>
          <b>QEVO-бот</b>
          <div>Привет! Давайте начнём с первой задачи. Напишите, что нужно сделать, — я заведу задачу на вас.</div>
        </div>
      </div>
      <form onSubmit={create} style={{ display: 'grid', gap: 8 }}>
        <input className="input" value={text} onChange={(e) => { setText(e.target.value); setAsk(null); }} maxLength={250}
          placeholder={`Например: ${EXAMPLES[0].toLowerCase()}`} aria-label="Первая задача" />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {EXAMPLES.map((x) => <button key={x} type="button" style={chip} onClick={() => { setText(x); setAsk(null); }}>{x}</button>)}
        </div>
        {ask ? (
          <div role="group" aria-label="К какому сроку?" style={{ display: 'grid', gap: 8 }}>
            <div><b>К какому сроку?</b> <span className="dim">{ask.unclear ? 'Время в тексте не понял — выберите:' : `«${ask.title}»`}</span></div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy} onClick={() => void create(undefined, day('today'))}>Сегодня</button>
              <button type="button" className="ui-btn ui-btn-outline ui-btn-md" disabled={busy} onClick={() => void create(undefined, day('tomorrow'))}>Завтра</button>
              <button type="button" className="ui-btn ui-btn-outline ui-btn-md" disabled={busy} onClick={() => void create(undefined, day('week'))}>Через неделю</button>
              <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" disabled={busy} onClick={() => void create(undefined, null)}>Без срока</button>
            </div>
          </div>
        ) : (
          <div>
            <button type="submit" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy}>
              <Icon name="plus" size={15} /> Создать первую задачу
            </button>
          </div>
        )}
        {err && <div role="alert" style={{ color: 'var(--danger)', fontSize: 13 }}>{err}</div>}
      </form>
      <div>
        <div className="dim" style={{ fontSize: 13, marginBottom: 6 }}>Или начните с другого:</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {manager && (
            <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => {
              navigate({ section: 'projects' });
              window.setTimeout(() => window.dispatchEvent(new Event(NEW_PROJECT_FOCUS)), 400);
            }}><Icon name="board" size={14} /> Создать первый проект</button>
          )}
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => navigate('/onboarding/ai-call?from=newbie')}>
            <Icon name="mic" size={14} /> Запустить первый созвон с ИИ
          </button>
          {manager && (
            <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => setInvite(true)}>
              <Icon name="user-plus" size={14} /> Пригласить коллег
            </button>
          )}
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => navigate({ section: 'agent' as Section })}>
            <Icon name="sparkles" size={14} /> Как работает ИИ-агент
          </button>
        </div>
      </div>
      <div className="dim" style={{ fontSize: 12 }}>
        «Фокус дня» — это три главных дела на сегодня. Он появится здесь, когда у вас будут задачи.
      </div>
      {invite && <InviteTeamDialog onClose={() => setInvite(false)} onDone={() => setInvite(false)} />}
    </section>
  );
}
