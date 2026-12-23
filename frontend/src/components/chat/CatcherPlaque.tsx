import { useState } from 'react';
import { ApiError, request } from '../../lib/api';
import { showToast } from '../../lib/notifications';
import { Icon } from '../Icon';

/**
 * #5228, Б1 + А2: «Ловец договорённостей» — плашка под сообщением с готовой задачей.
 * Видят только автор и названный исполнитель. Кнопки всегда одни и те же: «Создать задачу»
 * (у исполнителя — «Взять себе»), «Изменить», «Не задача». Ничего не создаётся без нажатия.
 * Цифр уверенности нет — только метка «не уверен».
 */
export interface CatcherCard {
  id: string; chatId: string; messageId: string; seq: number; siblings: number;
  title: string; quote: string; status: 'open' | 'dismissed'; mode: 'task' | 'remind' | 'self'; uncertain: boolean;
  author: { id: string; name: string | null } | null;
  assignee: { id: string; name: string | null } | null;
  candidates: { id: string; name: string | null }[];
  dueAt: string | null; dueLabel: string | null;
  /** #5316: пояс профиля — время срока показываем по нему */
  tz?: string | null;
  project: { id: string; name: string | null; guess: boolean } | null;
  similar: { id: string; title: string } | null;
  role: 'author' | 'assignee';
  seenBy: string[];
}

export const catcherApi = {
  list: (chatId: string) => request<{ items: CatcherCard[]; enabled?: boolean }>('GET', `/catcher/chats/${chatId}`),
  accept: (id: string, body: { take?: boolean; assigneeId?: string }) => request<{ taskId: string; already: boolean }>('POST', `/catcher/${id}/accept`, body),
  dismiss: (id: string, reason?: string) => request<{ askLess: boolean }>('POST', `/catcher/${id}/dismiss`, reason ? { reason } : {}),
  restore: (id: string) => request<{ ok: boolean }>('POST', `/catcher/${id}/restore`, {}),
  rare: (chatId: string, yes: boolean) => request<{ rare: boolean }>('POST', '/catcher/rare', { chatId, yes }),
  sticker: (id: string) => request<{ stickerId: string }>('POST', `/catcher/${id}/sticker`, {}),
};

const REASONS: [string, string][] = [
  ['not_agreement', 'Это не договорённость'], ['wrong_person', 'Не тот человек'], ['wrong_due', 'Не тот срок'], ['has_task', 'Уже есть задача'], ['skip', 'Пропустить'],
];

function dueText(c: CatcherCard): string {
  if (!c.dueAt) return 'срок?';
  const d = new Date(c.dueAt);
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
  try { if (c.tz) return d.toLocaleString('ru-RU', { ...opts, timeZone: c.tz }); } catch { /* неизвестный пояс — по часам устройства */ }
  return d.toLocaleString('ru-RU', opts);
}

const box: React.CSSProperties = {
  margin: '6px 0 2px', padding: '8px 10px', border: '1px solid var(--accent)', borderRadius: 'var(--radius)',
  background: 'var(--bg-elev)', fontSize: 13, maxWidth: 520,
};

export function CatcherPlaque({ cards, onChanged, onEdit, onCreated, asOf }: {
  cards: CatcherCard[];
  /** список плашек этого чата поменялся (принята, скрыта, вернули) */
  onChanged: () => void;
  /** «Изменить» — окно задачи из сообщения с полями плашки */
  onEdit: (c: CatcherCard) => void;
  onCreated: (taskId: string, c: CatcherCard) => void;
  /** А5: источник старше 3 дней — «по данным на …» (вкладка «От QEVO») */
  asOf?: string | null;
}) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [why, setWhy] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [pick, setPick] = useState<Record<string, string>>({});
  const open = cards.filter((c) => c.status === 'open');
  const hidden = cards.filter((c) => c.status === 'dismissed');

  const run = async (c: CatcherCard, fn: () => Promise<void>) => {
    setBusy(c.id);
    try { await fn(); } catch (e) { showToast({ kind: 'info', title: 'Не получилось', body: e instanceof ApiError ? e.message : 'Попробуйте ещё раз' }); }
    finally { setBusy(null); }
  };
  const accept = (c: CatcherCard) => run(c, async () => {
    const assigneeId = !c.assignee && c.candidates.length ? pick[c.id] : undefined;
    const r = await catcherApi.accept(c.id, c.role === 'assignee' ? { take: true } : assigneeId ? { assigneeId } : {});
    onCreated(r.taskId, c);
    onChanged();
  });
  const dismiss = (c: CatcherCard) => run(c, async () => {
    const r = await catcherApi.dismiss(c.id);
    setWhy(c.id);
    if (r.askLess) setAsk(c.chatId);
    onChanged();
  });
  const reason = (c: CatcherCard, code: string) => run(c, async () => {
    const r = await catcherApi.dismiss(c.id, code);
    setWhy(null);
    if (r.askLess) setAsk(c.chatId);
  });
  const remind = (c: CatcherCard) => run(c, async () => {
    if (!c.dueAt) throw new ApiError('VALIDATION', 'Срок не назван — напомнить не к чему');
    await request('POST', `/chats/${c.chatId}/messages/${c.messageId}/remind`, { remindAt: c.dueAt });
    await catcherApi.dismiss(c.id, 'skip');
    showToast({ kind: 'saved', title: 'Напомню', body: dueText(c) });
    onChanged();
  });

  const toSticker = (c: CatcherCard) => run(c, async () => {
    await catcherApi.sticker(c.id);
    showToast({ kind: 'saved', title: 'Стикер поставлен', body: c.dueAt && Date.parse(c.dueAt) > Date.now() ? dueText(c) : 'на сегодня' });
    onChanged();
  });

  const card = (c: CatcherCard) => {
    const seen = c.seenBy.length ? `видите вы и ${c.seenBy.join(', ')}` : 'видите только вы';
    const note = asOf && Date.now() - new Date(asOf).getTime() > 3 * 86_400_000
      ? <div className="dim" style={{ fontSize: 11 }}>по данным на {new Date(asOf).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</div> : null;
    // #5228, Б7: обещание себе — «Стикер на …», «Задача», «Не нужно»; видит только автор
    if (c.mode === 'self') {
      const ahead = !!c.dueAt && Date.parse(c.dueAt) > Date.now(); // #5496 п. 3: на прошедший срок стикер не ставим
      const when = ahead ? new Date(c.dueAt!).toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'сегодня';
      return (
        <div key={c.id} style={box} role="group" aria-label="Обещание себе">
          <div className="dim" style={{ fontSize: 12 }}><Icon name="sparkles" size={12} /> Себе:</div>
          <div style={{ fontWeight: 600, margin: '2px 0' }}>{c.title}</div>
          <div className="dim"><Icon name="clock" size={12} /> {dueText(c)}</div>
          {note}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy === c.id} onClick={() => void toSticker(c)}>Стикер на {when}</button>
            <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy === c.id} onClick={() => void accept(c)}>Задача</button>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy === c.id} onClick={() => void dismiss(c)}>Не нужно</button>
          </div>
          <div className="dim" style={{ fontSize: 11, marginTop: 4 }}>видите только вы</div>
        </div>
      );
    }
    if (c.mode === 'remind') {
      return (
        <div key={c.id} style={box} role="group" aria-label="Предложение QEVO">
          <div className="dim" style={{ fontSize: 12 }}><Icon name="sparkles" size={12} /> QEVO</div>
          {note}
          <div>{c.assignee?.name ?? 'Клиент'} обещал: <b>{c.title}</b>{c.dueAt ? `, ${dueText(c)}` : ''}. {c.dueAt && Date.parse(c.dueAt) > Date.now() ? 'Напомнить вам в этот срок?' : ''}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            {c.dueAt && Date.parse(c.dueAt) > Date.now() && <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy === c.id} onClick={() => void remind(c)}>Напомнить</button>}
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy === c.id} onClick={() => void dismiss(c)}>Не нужно</button>
          </div>
          <div className="dim" style={{ fontSize: 11, marginTop: 4 }}>{seen}</div>
        </div>
      );
    }
    const needPick = !c.assignee && c.candidates.length > 1;
    return (
      <div key={c.id} style={box} role="group" aria-label="Похоже на договорённость">
        <div className="dim" style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
          <Icon name="sparkles" size={12} /> Похоже на договорённость:
          {c.uncertain && <span style={{ border: '1px solid currentColor', borderRadius: 8, padding: '0 6px', fontSize: 11 }}>не уверен</span>}
        </div>
        <div style={{ fontWeight: 600, margin: '2px 0' }}>{c.title}</div>
        {note}
        <div className="dim" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <span><Icon name="user" size={12} /> {c.assignee?.name ?? (needPick ? 'кому?' : 'кому?')}</span>
          <span><Icon name="clock" size={12} /> {dueText(c)}</span>
          {c.project && <span><Icon name="folder" size={12} /> {c.project.name ?? 'проект'}{c.project.guess ? ' · можно сменить в «Изменить»' : ''}</span>}
        </div>
        {needPick && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }} role="radiogroup" aria-label="Кому">
            {c.candidates.map((p) => (
              <button key={p.id} type="button" role="radio" aria-checked={pick[c.id] === p.id}
                className={`ui-btn ui-btn-sm ${pick[c.id] === p.id ? 'ui-btn-secondary' : 'ui-btn-outline'}`}
                onClick={() => setPick((x) => ({ ...x, [c.id]: p.id }))}>{p.name}</button>
            ))}
          </div>
        )}
        {c.similar && (
          <div style={{ marginTop: 4 }}>
            Похожая открытая задача: #{c.similar.id} «{c.similar.title}».{' '}
            <a className="link-btn" href={`/task/${c.similar.id}`} target="_blank" rel="noreferrer">Открыть</a>
          </div>
        )}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy === c.id || (needPick && !pick[c.id] && c.role === 'author')} onClick={() => void accept(c)}>
            {c.role === 'assignee' ? 'Взять себе' : 'Создать задачу'}
          </button>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy === c.id} onClick={() => onEdit(c)}>Изменить</button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy === c.id} onClick={() => void dismiss(c)}>Не задача</button>
        </div>
        <div className="dim" style={{ fontSize: 11, marginTop: 4 }}>{seen}</div>
      </div>
    );
  };

  const whyCard = why ? cards.find((c) => c.id === why) : null;
  return (
    <div>
      {open.length > 0 && (all ? open.map(card) : card(open[0]))}
      {open.length > 1 && !all && (
        <button type="button" className="chat-thread-link" onClick={() => setAll(true)}>ещё {open.length - 1}</button>
      )}
      {/* «Не задача» — серая точка у сообщения, по щелчку плашка возвращается */}
      {hidden.map((c) => (
        <button key={c.id} type="button" className="chat-thread-link catcher-restore" title="Предложение QEVO скрыто — вернуть" aria-label="Вернуть предложение QEVO"
          onClick={() => void run(c, async () => { await catcherApi.restore(c.id); onChanged(); })}>
          <span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: 'var(--muted, #9aa0a6)' }} />
        </button>
      ))}
      {whyCard && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '4px 0' }} role="group" aria-label="Почему не задача">
          {REASONS.map(([code, label]) => (
            <button key={code} type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => void reason(whyCard, code)}>{label}</button>
          ))}
        </div>
      )}
      {ask && (
        <div className="dim" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', margin: '4px 0' }}>
          Показывать реже в этом чате?
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => { void catcherApi.rare(ask, true).finally(() => setAsk(null)); }}>Да</button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => { void catcherApi.rare(ask, false).finally(() => setAsk(null)); }}>Нет</button>
        </div>
      )}
    </div>
  );
}
