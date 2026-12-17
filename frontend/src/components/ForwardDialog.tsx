import { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icon';
import { api, ApiError } from '../lib/api';
import { useEscape } from '../hooks/useEscape';
import { overlayProps } from '../lib/overlay';

/**
 * Куда переслать сообщение (просьба заказчика: «кнопка пересылки, как в Telegram»).
 *
 * Раньше чужие слова переносили руками: выделить, скопировать, перейти, вставить — и
 * потерять по дороге и вложения, и автора. Здесь выбирают чат, и сообщение уходит
 * целиком, с подписью «Переслано от …».
 *
 * Список — те же чаты, что в разделе: показываем их все с поиском, потому что
 * пересылают обычно в тот чат, который в списке далеко не первый.
 *
 * #5350/#5351: получателей отмечают галочками — сколько нужно, — и отправляют одной
 * кнопкой «Переслать». Раньше первый же щелчок сразу отправлял одному.
 */
export function ForwardDialog({ chatId, messageIds, preview, onClose, onDone, text }: {
  chatId: string;
  /** Одно сообщение или выделенные (#4640) — тогда одним запросом, в порядке времени. */
  messageIds: string[];
  /** Что именно пересылают — видно перед выбором: чтобы не отправить не то. */
  preview: string;
  onClose: () => void;
  /** Куда ушло: чаты и их названия через запятую. */
  onDone: (toChatIds: string[], title: string) => void;
  /** #5282: отправить готовый текст (ответ бота) — новым сообщением, а не пересылкой */
  text?: string;
}) {
  useEscape(onClose);
  const [chats, setChats] = useState<{ id: string; title: string; kind: string }[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.listChats()
      .then((r) => setChats((r.items ?? r ?? []).map((c: any) => ({
        id: String(c.id), title: String(c.title ?? c.peer_name ?? 'Без названия'), kind: String(c.kind ?? 'group'),
      }))))
      .catch((e) => setErr(e instanceof ApiError ? e.message : 'Список чатов не загрузился'));
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return chats
      .filter((c) => String(c.id) !== String(chatId))
      .filter((c) => !q || c.title.toLowerCase().includes(q));
  }, [chats, query, chatId]);

  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));

  /** По очереди в каждый отмеченный чат; не ушедшие остаются отмеченными — можно повторить. */
  const send = async () => {
    if (!picked.length) return;
    setBusy(true); setErr('');
    const done: { id: string; title: string }[] = []; const failed: string[] = []; let why = '';
    for (const id of picked) {
      const to = chats.find((c) => c.id === id); if (!to) continue;
      try {
        await (text !== undefined
          ? api.sendChatMessage(to.id, text)
          : messageIds.length > 1
            ? api.forwardMessages(chatId, messageIds, to.id)
            : api.forwardMessage(chatId, messageIds[0], to.id));
        done.push(to);
      } catch (e) {
        failed.push(to.id); why = e instanceof ApiError ? e.message : '';
      }
    }
    setBusy(false);
    if (!failed.length) { onDone(done.map((d) => d.id), done.map((d) => `«${d.title}»`).join(', ')); return; }
    setPicked(failed);
    const names = failed.map((id) => `«${chats.find((c) => c.id === id)?.title ?? id}»`).join(', ');
    setErr(`${done.length ? `Ушло в ${done.length}. ` : ''}Не удалось отправить в ${names}${why ? `: ${why}` : ''}`);
  };

  return (
    <div className="modal-overlay" {...overlayProps(onClose)}>
      <div className="modal-card forward-card" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3><Icon name="reply" size={16} /> {text !== undefined ? 'Отправить в чат' : messageIds.length > 1 ? `Переслать сообщения (${messageIds.length})` : 'Переслать сообщение'}</h3>
          <button className="drawer-close" onClick={onClose} title="Закрыть" aria-label="Закрыть">
            <Icon name="close" size={20} />
          </button>
        </div>

        {/* Что пересылаем: без этого легко отправить соседнюю реплику. */}
        <div className="msg-quote-src">«{preview.slice(0, 200)}»</div>

        <input
          className="input input-sm"
          placeholder="Поиск чата…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        {err && <div className="error-text">{err}</div>}

        <div className="forward-list">
          {visible.map((c) => (
            <label key={c.id} className="forward-item" style={picked.includes(c.id) ? { background: 'var(--hover)' } : undefined}>
              <input type="checkbox" checked={picked.includes(c.id)} disabled={busy} onChange={() => toggle(c.id)} />
              <Icon name={c.kind === 'dm' ? 'user' : c.kind === 'project' ? 'board' : 'hash'} size={14} />
              <span className="forward-item-title">{c.title}</span>
            </label>
          ))}
          {!visible.length && <div className="dim">Ничего не нашлось</div>}
        </div>

        <div className="drawer-row" style={{ margin: 0 }}>
          <button className="ui-btn ui-btn-primary ui-btn-md" style={{ flex: 1 }} disabled={busy || !picked.length} onClick={() => void send()}>
            {busy ? 'Отправляю…' : !picked.length ? 'Отметьте, кому отправить' : `${text !== undefined ? 'Отправить' : 'Переслать'}${picked.length > 1 ? ` в ${picked.length} ${picked.length < 5 ? 'чата' : 'чатов'}` : ''}`}
          </button>
          <button className="ui-btn ui-btn-ghost ui-btn-md" onClick={onClose} disabled={busy}>Отмена</button>
        </div>
      </div>
    </div>
  );
}
