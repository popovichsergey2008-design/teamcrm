import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, request } from '../../lib/api';
import { openChatMessage } from '../../lib/chat-jump';
import { navigate } from '../../lib/router';
import { showToast } from '../../lib/notifications';
import { INBOX_CHANGED } from '../../lib/inbox-api';
import { CatcherPlaque, type CatcherCard } from '../chat/CatcherPlaque';
import { Icon } from '../Icon';

/**
 * #5228, А3: вкладка «От QEVO» — черновики ИИ, которые ждут решения человека: плашки из чатов,
 * не разобранные за сутки, и договорённости из созвонов, если протокол никто не открыл.
 * Не больше 5 карточек в день; не тронутые 3 дня — в архиве ниже. Кнопки — как в чате (А2).
 */
interface MeetingCard { id: string; title: string; quote: string | null; dueAt: string | null; sec: number | null; meetingId: string; meetingTitle: string | null; assignee: string | null; projectId: string | null }
type Item = { type: 'fact'; shownAt: string; sourceAt: string | null; card: CatcherCard } | { type: 'meeting'; shownAt: string; sourceAt: string | null; card: MeetingCard };

const stamp = (s: number | null) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const box: React.CSSProperties = { margin: '6px 0', padding: '8px 10px', border: '1px solid var(--accent)', borderRadius: 'var(--radius)', fontSize: 13 };

export function QevoInbox() {
  const [data, setData] = useState<{ items: Item[]; archive: Item[] } | null>(null);
  const [showArchive, setShowArchive] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    request<{ items: Item[]; archive: Item[] }>('GET', '/catcher/inbox').then(setData).catch(() => setData({ items: [], archive: [] }));
  }, []);
  useEffect(() => { load(); }, [load]);
  const changed = () => { load(); window.dispatchEvent(new Event(INBOX_CHANGED)); };

  const meetingAct = async (c: MeetingCard, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(c.id);
    try { await fn(); if (ok) showToast({ kind: 'saved', title: ok, body: c.title }); changed(); }
    catch (e) { showToast({ kind: 'info', title: 'Не получилось', body: e instanceof ApiError ? e.message : 'Попробуйте ещё раз' }); }
    finally { setBusy(null); }
  };

  const render = (it: Item) => {
    if (it.type === 'fact') {
      return (
        <div key={`f${it.card.id}`}>
          <div className="dim" style={{ fontSize: 11 }}>
            Из чата ·{' '}
            <button type="button" className="link-btn" onClick={() => openChatMessage(it.card.chatId, it.card.messageId)}>открыть в чате</button>
          </div>
          <CatcherPlaque
            cards={[it.card]} asOf={it.sourceAt}
            onChanged={changed}
            onEdit={(c) => openChatMessage(c.chatId, c.messageId)}
            onCreated={(taskId) => showToast({ kind: 'saved', title: 'Задача создана', body: `#${taskId}` })}
          />
        </div>
      );
    }
    const c = it.card;
    const old = it.sourceAt && Date.now() - new Date(it.sourceAt).getTime() > 3 * 86_400_000;
    return (
      <div key={`m${c.id}`} style={box} role="group" aria-label="Договорённость из созвона">
        <div className="dim" style={{ fontSize: 12 }}>
          <Icon name="video" size={12} /> Договорённость из созвона «{c.meetingTitle ?? 'созвон'}»{c.sec != null ? ` · ${stamp(c.sec)}` : ''}
        </div>
        <div style={{ fontWeight: 600, margin: '2px 0' }}>{c.title}</div>
        {old && <div className="dim" style={{ fontSize: 11 }}>по данным на {new Date(it.sourceAt!).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</div>}
        <div className="dim" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <span><Icon name="user" size={12} /> {c.assignee ?? 'кому?'}</span>
          <span><Icon name="clock" size={12} /> {c.dueAt ? new Date(c.dueAt).toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'срок?'}</span>
        </div>
        {c.quote && <div className="dim" style={{ marginTop: 4 }}>«{c.quote.slice(0, 200)}»</div>}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy === c.id || !c.projectId} title={c.projectId ? undefined : 'Без проекта — нажмите «Изменить»'}
            onClick={() => void meetingAct(c, () => api.applyMeetingDraft(c.id, {}), 'Задача создана')}>Создать задачу</button>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => navigate({ section: 'chat', view: 'meetings', meetingId: c.meetingId })}>Изменить</button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" disabled={busy === c.id} onClick={() => void meetingAct(c, () => api.rejectMeetingDraft(c.id))}>Не то</button>
        </div>
      </div>
    );
  };

  if (!data) return null;
  if (!data.items.length && !data.archive.length) return null;
  return (
    <div className="ib-pad" style={{ paddingBottom: 4 }}>
      {/* #5496 п. 3: число одно — на вкладке; здесь только название блока */}
      {data.items.length > 0 && <div className="ib-group">Договорённости из чатов и созвонов</div>}
      {data.items.map(render)}
      {data.archive.length > 0 && (
        <>
          <button type="button" className="chat-thread-link" aria-expanded={showArchive} onClick={() => setShowArchive((v) => !v)}>
            Архив · {data.archive.length}
          </button>
          {showArchive && data.archive.map(render)}
        </>
      )}
    </div>
  );
}
