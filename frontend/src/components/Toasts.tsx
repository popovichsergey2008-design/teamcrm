import { KeyboardEvent, lazy, PointerEvent, Suspense, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { isTaskToast, notifyChatsChanged, SEEN_EVENT, SeenDetail, TOAST_EVENT, ToastPayload } from '../lib/notifications';
import { api } from '../lib/api';
import { subscribeChats } from '../lib/chats-feed';
import { loadMissed, missedKey, saveMissed, toastKey } from '../lib/missed-store';

/** Ответить на напоминание прямо во всплывашке (#5661) — своим куском. */
const ReminderActions = lazy(() => import('./stickers/ReminderActions'));
const isReminder = (t: ToastPayload) => /^\/stickers\/|\/reminder-/.test(t.inboxPath ?? '');

interface Toast extends ToastPayload { id: number; /** Когда ушла в «Пропущенные». */ at?: number }
// #4710: на секунду дольше — заказчик не успевал прочитать
const LIFETIME_MS = 7000;
const SAVED_LIFETIME_MS = 2500;
/** Убрали мышь с всплывашки, которую читали, — ещё столько, чтобы дочитать. */
const AFTER_HOVER_MS = 3000;
// #4710: столбиком, как в Telegram — несколько сразу, новое снизу
const MAX_VISIBLE = 4;
const MAX_MISSED = 20;

/** Человек печатает: поле ввода, многострочное поле или редактируемый блок. */
function isTyping(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) return !el.readOnly && /^(text|search|email|url|tel|password|number|)$/.test(el.type);
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Всплывающие уведомления о новых сообщениях.
 *
 * Раньше о сообщении сообщал только счётчик в шапке и системное уведомление
 * браузера — а его разрешение обычно не выдают, и человек не узнавал ни о чём.
 * Это видно всегда: клик открывает чат с сообщением.
 *
 * #4710: исчезнувшее не пропадает — оно уходит в «Пропущенные» (строка внизу справа),
 * оттуда его можно открыть. Пока мышь на всплывашке, она не гаснет. Как в Telegram:
 * столбиком, у сообщения — «Прочитано», над столбиком — «Прочитать все» и «Скрыть все».
 */
/*
  #4967: свёрнутый колокольчик «Пропущенные» стоит в правом нижнем углу — ровно над кнопкой
  отправки в чате. Нажатие открывает список.
*/
/*
  #5025: значок «Пропущенные уведомления» свободно по экрану не перетаскивается — он случайно
  уезжал и «терялся». Сохранённое раньше место стираем.
  #5089: но вдоль правого края его можно сдвинуть вверх или вниз на 3 см — если закрыл кнопку
  или текст. Дальше не уходит, поэтому не потеряется.
*/
try { localStorage.removeItem('qevo.toasts.shift'); } catch { /* нет хранилища — нечего стирать */ }

/** 3 см: в CSS сантиметр — 37,8 точки. */
const SHIFT_MAX = 113;
const SHIFT_KEY = 'qevo.toasts.tabY';
const clampShift = (v: number) => Math.max(-SHIFT_MAX, Math.min(SHIFT_MAX, Math.round(v) || 0));
const loadShift = () => { try { return clampShift(Number(localStorage.getItem(SHIFT_KEY))); } catch { return 0; } };
const saveShift = (v: number) => { try { localStorage.setItem(SHIFT_KEY, String(v)); } catch { /* останется до перезагрузки */ } };

export function Toasts({ onOpenChat, onOpenFeed, onOpenFocus, onOpenMeetings, onOpenSupport, onOpenInbox }: {
  onOpenChat: (chatId?: string, threadId?: string) => void;
  onOpenFeed?: () => void;
  onOpenFocus?: () => void;
  onOpenMeetings?: () => void;
  /** Служба заботы: щелчок открывает разговор — в консоли это единственный вид новостей. */
  onOpenSupport?: (conversationId?: string) => void;
  /** Ящик уведомлений оболочки: перейти по пути и отметить прочитанным. */
  onOpenInbox?: (id?: string, path?: string) => void;
}) {
  const [items, setItems] = useState<Toast[]>([]);
  const [missed, setMissed] = useState<Toast[]>(() => loadMissed<Toast>());
  // #4832 (14.12): «Пропущенные» общие для всех вкладок — пишем в хранилище, соседи подхватывают
  useEffect(() => { saveMissed(missed); }, [missed]);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === missedKey()) setMissed(loadMissed<Toast>()); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const [missedOpen, setMissedOpen] = useState(false);
  const [shift, setShift] = useState(loadShift);
  /** Откуда потянули; moved — уже сдвинули, и отпускание не должно открыть список. */
  const drag = useRef<{ y: number; from: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const dragStart = (e: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    // крестик внутри значка живёт сам по себе: захват увёл бы у него щелчок
    if (e.button !== 0 || (e.target as Element).closest('.toast-close')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, from: shift, moved: false };
  };
  const dragMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    // дрогнула рука при щелчке — не сдвиг
    if (!d.moved && Math.abs(e.clientY - d.y) < 5) return;
    d.moved = true;
    setShift(clampShift(d.from + e.clientY - d.y));
  };
  const dragEnd = () => {
    if (drag.current?.moved) { dragged.current = true; saveShift(shift); }
    drag.current = null;
  };
  const shiftByKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const next = clampShift(shift + (e.key === 'ArrowUp' ? -20 : 20));
    setShift(next); saveShift(next);
  };
  /*
    #4830: пока человек пишет сообщение или комментарий, всплывашки уходят с глаз —
    они стояли поверх поля ввода (особенно на ноутбуке). Ничего не теряется: погасшее
    само уходит в «Пропущенные», а стопка возвращается, как только фокус ушёл из поля.
  */
  const [typing, setTyping] = useState(() => isTyping(document.activeElement));
  useEffect(() => {
    const sync = () => setTyping(isTyping(document.activeElement));
    // focusout срабатывает до того, как фокус переехал, — сверяемся на следующем такте
    const onOut = () => window.setTimeout(sync, 0);
    document.addEventListener('focusin', sync);
    document.addEventListener('focusout', onOut);
    return () => { document.removeEventListener('focusin', sync); document.removeEventListener('focusout', onOut); };
  }, []);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  /** Погасла сама — не прочитана: новость уходит в «Пропущенные», «Сохранено» — просто исчезает. */
  const expire = (t: Toast) => {
    timers.current.delete(t.id);
    setItems((prev) => prev.filter((x) => x.id !== t.id));
    if (t.kind !== 'saved') setMissed((prev) => [{ ...t, at: Date.now() }, ...prev.filter((x) => x.id !== t.id && toastKey(x) !== toastKey(t))].slice(0, MAX_MISSED));
  };
  const arm = (t: Toast, ms: number) => {
    clearTimeout(timers.current.get(t.id));
    timers.current.set(t.id, setTimeout(() => expire(t), ms));
  };
  const drop = (id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setItems((prev) => prev.filter((x) => x.id !== id));
    setMissed((prev) => prev.filter((x) => x.id !== id));
  };

  useEffect(() => {
    let seq = 0;
    const all = timers.current;
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<ToastPayload>).detail;
      if (!detail) return;
      // номер уникален и между вкладками: список «Пропущенных» у них общий
      const item: Toast = { ...detail, id: Date.now() * 1000 + (++seq % 1000) };
      // копить бесконечно нельзя: при активной переписке экран заполнится целиком;
      // вытесненная — тоже не прочитана, ей место в «Пропущенных»
      setItems((prev) => {
        // та же тема (напоминание о той же встрече) — прежняя карточка уступает место новой
        const same = item.replaceKey ? prev.filter((x) => x.replaceKey === item.replaceKey) : [];
        for (const old of same) { clearTimeout(all.get(old.id)); all.delete(old.id); }
        const next = [...prev.filter((x) => !same.includes(x)), item];
        for (const old of next.slice(0, -MAX_VISIBLE)) { clearTimeout(all.get(old.id)); queueMicrotask(() => expire(old)); }
        return next.slice(-MAX_VISIBLE);
      });
      // «Сохранено» гаснет быстрее: это ответ на действие, а не новость, ради
      // которой стоит держать место на экране.
      // #5516 п. 1: на телефоне напоминание не держим на экране до начала встречи — оно закрывало меню
      // и кнопки; через 12 секунд уходит в «Пропущенные», запись остаётся во «Входящих»
      // #5271 п. 5: на телефоне уведомление о задаче уходит само через 5 секунд — в «Пропущенные»
      if (isTaskToast(item) && !isReminder(item) && window.matchMedia('(max-width: 720px)').matches) arm(item, 5_000);
      else if (item.expireAt && !window.matchMedia('(max-width: 720px)').matches) arm(item, Math.max(LIFETIME_MS, item.expireAt - Date.now()));
      else if (item.expireAt) arm(item, 12_000);
      else if (!item.sticky) arm(item, item.kind === 'saved' ? SAVED_LIFETIME_MS : LIFETIME_MS);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      for (const t of all.values()) clearTimeout(t);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /*
    #4832: чат прочитан или задача открыта (где угодно — в разделе, в карточке, с другого
    места) — их всплывашки и «Пропущенные» уходят сами. Раньше висело уведомление о
    сообщении, на которое уже ответили.
  */
  useEffect(() => {
    const onSeen = (e: Event) => {
      const d = (e as CustomEvent<SeenDetail>).detail ?? {};
      const task = d.taskId ? `/task/${d.taskId}` : '';
      const ids = new Set(d.inboxIds ?? []);
      const hit = (t: Toast) => (!!d.chatId && t.chatId === d.chatId && !t.threadId && (!t.section || t.section === 'chat'))
        || (!!d.threadId && t.threadId === d.threadId)
        || (!!task && !!t.inboxPath && (t.inboxPath + '/').startsWith(task + '/'))
        // прочитано во «Входящих» — здесь, в другой вкладке или на телефоне
        || (t.section === 'inbox' && (!!d.inboxAll || (!!t.inboxId && ids.has(t.inboxId)) || (!!d.inboxPath && t.inboxPath?.split('?')[0] === d.inboxPath)));
      setItems((prev) => prev.filter((t) => !hit(t) || (clearTimeout(timers.current.get(t.id)), false)));
      setMissed((prev) => prev.filter((t) => !hit(t)));
    };
    window.addEventListener(SEEN_EVENT, onSeen);
    // страховка (#4832, 10.12): сокет моргнул, и «прочитано» с другого устройства не дошло —
    // общий список чатов говорит, что непрочитанного в чате нет, значит и в «Пропущенных» ему не место
    const unsub = subscribeChats((list) => {
      const read = new Set(list.filter((c) => !Number(c.unread) && !c.markedUnread).map((c) => String(c.id)));
      setMissed((prev) => (prev.some((t) => t.chatId && !t.threadId && (!t.section || t.section === 'chat') && read.has(t.chatId))
        ? prev.filter((t) => !(t.chatId && !t.threadId && (!t.section || t.section === 'chat') && read.has(t.chatId)))
        : prev));
    });
    return () => { window.removeEventListener(SEEN_EVENT, onSeen); unsub(); };
  }, []);

  // страницу закрыли или обновили, а напоминание ещё ждало ответа — в «Пропущенные» (#5661)
  useEffect(() => {
    const keep = items.filter((t) => t.sticky);
    if (!keep.length) return;
    const onHide = () => saveMissed([...keep, ...missed]);
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [items, missed]);

  // «через N мин» в напоминании о встрече — раз в 20 секунд, пока такое видно
  const [, retick] = useState(0);
  const hasLive = items.some((t) => !!t.live);
  useEffect(() => {
    if (!hasLive) return;
    const iv = setInterval(() => retick((n) => n + 1), 20_000);
    return () => clearInterval(iv);
  }, [hasLive]);

  /** Сообщение прочитано: чат отмечаем на сервере, его всплывашки убираем отовсюду. */
  const markRead = (list: Toast[]) => {
    const chats = [...new Set(list.filter((t) => t.chatId && (!t.section || t.section === 'chat')).map((t) => t.chatId as string))];
    const gone = new Set(list.map((t) => t.id));
    for (const t of [...items, ...missed]) if (t.chatId && chats.includes(t.chatId)) gone.add(t.id);
    for (const id of gone) drop(id);
    if (chats.length) void Promise.allSettled(chats.map((id) => api.markChatRead(id))).then(notifyChatsChanged);
  };
  /** Скрыть с глаз, но не потерять: всё видимое — в «Пропущенные». */
  const hideAll = () => {
    for (const t of items) clearTimeout(timers.current.get(t.id));
    const news = items.filter((t) => t.kind !== 'saved');
    const now = Date.now();
    setMissed((prev) => [...news.reverse().map((t) => ({ ...t, at: now })), ...prev.filter((x) => !news.some((n) => n.id === x.id || toastKey(n) === toastKey(x)))].slice(0, MAX_MISSED));
    setItems([]);
    setMissedOpen(false);
  };

  const open = (t: Toast) => {
    drop(t.id);
    // «Сохранено» никуда не ведёт: щелчок просто убирает её с глаз.
    if (t.kind === 'saved') return;
    if (t.section === 'feed') onOpenFeed?.();
    else if (t.section === 'focus') onOpenFocus?.();
    else if (t.section === 'meetings') onOpenMeetings?.();
    else if (t.section === 'support') onOpenSupport?.(t.conversationId);
    else if (t.section === 'inbox') onOpenInbox?.(t.inboxId, t.inboxPath);
    else onOpenChat(t.chatId, t.threadId);
    if (missed.length <= 1) setMissedOpen(false);
  };

  const card = (t: Toast, live: boolean) => (
    <button
      key={t.id}
      className={`toast${t.kind === 'saved' ? ' toast-saved' : ''}`}
      onClick={() => open(t)}
      // читают — не гасим; ушли — даём дочитать
      onMouseEnter={live ? () => clearTimeout(timers.current.get(t.id)) : undefined}
      onMouseLeave={live && !t.sticky && !t.expireAt ? () => arm(t, t.kind === 'saved' ? SAVED_LIFETIME_MS : AFTER_HOVER_MS) : undefined}
      title={t.kind === 'saved' ? 'Скрыть'
        : t.section === 'feed' ? 'Открыть ленту'
        : t.section === 'focus' ? 'Открыть фокус дня'
          : t.section === 'meetings' ? 'Открыть встречи'
            : t.section === 'support' ? 'Открыть обращение'
              : t.section === 'inbox' ? 'Открыть'
                : 'Открыть сообщение'}
    >
      <Icon
        name={t.kind === 'saved' ? 'check' : t.section === 'support' ? 'support' : t.section === 'chat' || !t.section ? 'chat' : 'bell'}
        size={16}
      />
      <span className="toast-text">
        <span className="toast-title">{t.title}</span>
        <span className="toast-body">{t.live ? t.live() : t.body}</span>
        {isReminder(t) && <Suspense fallback={null}><ReminderActions path={t.inboxPath!} onAnswered={() => drop(t.id)} onOpen={() => open(t)} /></Suspense>}
      </span>
      {t.chatId && (!t.section || t.section === 'chat') && (
        <span
          className="toast-close"
          role="button"
          aria-label="Отметить прочитанным"
          title="Прочитано"
          onClick={(e) => { e.stopPropagation(); markRead([t]); }}
        >
          <Icon name="check-check" size={14} />
        </span>
      )}
      <span
        className="toast-close"
        role="button"
        aria-label="Скрыть"
        title="Скрыть"
        // закрыл не глядя то, что ждало ответа, — остаётся в «Пропущенных»
        onClick={(e) => { e.stopPropagation(); if (live && t.sticky) expire(t); else drop(t.id); }}
      >
        <Icon name="close" size={13} />
      </span>
    </button>
  );

  if (!items.length && !missed.length) return null;
  /** Свёрнутый значок у правого края: только его и можно двигать. */
  const tab = !items.length && !missedOpen;
  const shownCards = [...(missedOpen ? missed : []), ...items].filter((t) => t.kind !== 'saved');
  return (
    <div
      // #5025 (30.11): один свёрнутый «язычок» — не в правом нижнем углу (там кнопка «Отправить» в чатах), а у правой кромки выше
      className={`toasts${typing && !missedOpen ? ' toasts-typing' : ''}${tab && missed.length ? ' toasts-tab' : ''}`}
      aria-hidden={typing && !missedOpen ? true : undefined}
      style={{
        ...(tab && shift ? { marginTop: shift } : {}),
        ...(missedOpen ? { maxHeight: 'calc(100vh - 32px)', overflowY: 'auto' } : {}),
      }}
    >
      {/* #5355: «Скрыть все» — от двух любых всплывашек, и «Задача создана» тоже: закрывать по одной неудобно */}
      {(shownCards.length >= 2 || items.length >= 2) && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
          {shownCards.length >= 2 && (
          <button className="ui-btn ui-btn-secondary ui-btn-sm" onClick={() => markRead(shownCards)}>
            <Icon name="check-check" size={14} /> Прочитать все
          </button>
          )}
          <button className="ui-btn ui-btn-secondary ui-btn-sm" onClick={() => (missedOpen && !items.length ? setMissedOpen(false) : hideAll())}>
            <Icon name="close" size={14} /> Скрыть все
          </button>
        </div>
      )}
      {missedOpen && missed.map((t) => card(t, false))}
      {missed.length > 0 && (
        // #4830: свёрнутые «Пропущенные» — маленький значок с числом, а не карточка во всю ширину над полем ввода
        <button
          className={`toast${missedOpen ? '' : ' toast-missed'}`}
          onClick={() => { if (dragged.current) { dragged.current = false; return; } setMissedOpen((v) => !v); }}
          {...(tab ? { onPointerDown: dragStart, onPointerMove: dragMove, onPointerUp: dragEnd, onPointerCancel: dragEnd, onKeyDown: shiftByKey } : {})}
          aria-expanded={missedOpen}
          aria-label={`Пропущенные уведомления: ${missed.length}`}
          title={missedOpen ? 'Свернуть' : 'Пропущенные уведомления — показать, что пришло, пока вас не было. Мешает — потяните вверх или вниз'}
        >
          <Icon name="bell" size={16} />
          {missedOpen ? (
            <span className="toast-text">
              <span className="toast-title">Пропущенные уведомления · {missed.length}</span>
              <span className="toast-body">Свернуть</span>
            </span>
          ) : <span className="toast-missed-n">{missed.length}</span>}
          <span
            className="toast-close"
            role="button"
            aria-label="Очистить пропущенные"
            title="Очистить"
            onClick={(e) => { e.stopPropagation(); setMissed([]); setMissedOpen(false); }}
          >
            <Icon name="close" size={13} />
          </span>
        </button>
      )}
      {items.map((t) => card(t, true))}
    </div>
  );
}
