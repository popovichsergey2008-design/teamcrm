import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { writeDraft } from '../lib/chat-drafts';
import { showToast } from '../lib/notifications';

/**
 * #5118 п. 7: действия по выделенному тексту.
 *
 * Выделили текст в чате, задаче, протоколе встречи или в «Пульсе» — над ним панель:
 * «Сделать задачей», «Ответить» (только в чате), «Назначить…», «В протокол» (только во
 * встрече), «Спросить бота об этом». Ctrl+B — «Сделать задачей» по выделенному.
 *
 * Ничего не создаётся без человека: задача открывается окном постановки (исполнитель,
 * срок и проект подбираются из текста, создаёт кнопка «Создать»), бот получает текст
 * черновиком, протокол дополняется по нажатию. Поля ввода не трогаем: там выделяют,
 * чтобы править.
 */
const AREAS = '[data-msg], .drawer-task, [data-meeting-id], .pulse-page';

type Picked = { text: string; x: number; y: number; msgId: string | null; meetingId: string | null };

function pick(): Picked | null {
  const sel = window.getSelection();
  const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? '';
  if (!sel || sel.isCollapsed || text.length < 3 || text.length > 3000) return null;
  const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
  if (!node || node.closest('input, textarea, [contenteditable="true"], [data-no-selection-bar]')) return null;
  const area = node.closest(AREAS);
  if (!area) return null;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  if (!r.width && !r.height) return null;
  return {
    text,
    x: Math.max(8, Math.min(r.left + r.width / 2, window.innerWidth - 8)),
    y: r.top,
    msgId: node.closest('[data-msg]')?.getAttribute('data-msg') ?? null,
    meetingId: node.closest('[data-meeting-id]')?.getAttribute('data-meeting-id') ?? null,
  };
}

const quote = (t: string) => `«${t.length > 600 ? `${t.slice(0, 600)}…` : t}»`;

function askBot(text: string) {
  writeDraft('chat:anthill', text);
  window.setTimeout(() => window.dispatchEvent(new Event('teamcrm:open-bot')), 0);
}

function makeTask(text: string) {
  window.dispatchEvent(new CustomEvent('teamcrm:quick-task', { detail: { text } }));
}

export function SelectionBar() {
  const [p, setP] = useState<Picked | null>(null);
  const timer = useRef(0);

  useEffect(() => {
    /*
      #5251: правая кнопка открывает меню сообщения — панель над выделением наезжала на него
      и закрывала текст. Пока открыто меню (правой кнопкой или «⋯»), панели нет.
    */
    const menuOpen = () => !!document.querySelector('[role="menu"]');
    const check = (e?: Event) => {
      if (e instanceof MouseEvent && e.button !== 0) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setP(menuOpen() ? null : pick()), 120);
    };
    const hide = () => { window.clearTimeout(timer.current); setP(null); };
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        const cur = pick();
        if (!cur) return; // в редакторе Ctrl+B — жирный, его не отнимаем
        e.preventDefault();
        setP(null);
        makeTask(cur.text);
      }
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('mouseup', check);
    document.addEventListener('keyup', check);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('contextmenu', hide, true);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('contextmenu', hide, true);
      window.clearTimeout(timer.current);
      document.removeEventListener('mouseup', check);
      document.removeEventListener('keyup', check);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('keydown', key);
    };
  }, []);

  if (!p) return null;
  const done = () => { setP(null); window.getSelection()?.removeAllRanges(); };
  const btn = (label: string, title: string, run: () => void) => (
    <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" title={title}
      onMouseDown={(e) => e.preventDefault()} onClick={() => { run(); done(); }}
      style={{ color: 'inherit', whiteSpace: 'nowrap' }}>{label}</button>
  );
  return (
    <div role="toolbar" aria-label="Действия с выделенным текстом" data-pop
      style={{
        position: 'fixed', left: p.x, top: Math.max(8, p.y - 44), transform: 'translateX(-50%)', zIndex: 80,
        display: 'flex', gap: 2, padding: 3, borderRadius: 10, background: 'var(--bg-elev)', color: 'var(--text)',
        border: '1px solid var(--border)', boxShadow: 'var(--shadow-lg, 0 8px 28px rgba(16,24,40,.18))', maxWidth: 'calc(100vw - 16px)', overflowX: 'auto',
      }}>
      {btn('Сделать задачей', 'Окно постановки: исполнитель, срок и проект из текста · Ctrl+B', () => makeTask(p.text))}
      {p.msgId && btn('Ответить', 'Ответить в чате с этой цитатой', () => window.dispatchEvent(new CustomEvent('qevo:reply-selection', { detail: { messageId: p.msgId, text: p.text } })))}
      {btn('Назначить…', 'Поручить человеку — бот спросит кому и к какому сроку, без «да» ничего не создаёт', () => askBot(`Поручи это: ${quote(p.text)}`))}
      {p.meetingId && btn('В протокол', 'Дописать в сводку этой встречи', () => {
        const id = p.meetingId!;
        api.addToMeetingSummary(id, p.text)
          .then(() => showToast({ kind: 'info', title: 'Добавлено в протокол', body: 'Сводка встречи дополнена.' }))
          .catch(() => showToast({ kind: 'info', title: 'Не добавилось', body: 'Попробуйте ещё раз' }));
      })}
      {btn('Спросить бота', 'Открыть QEVO-бота с этим текстом', () => askBot(`${quote(p.text)}\n`))}
    </div>
  );
}
