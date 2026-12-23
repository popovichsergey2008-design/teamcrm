import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { FAVORITES_CHANGED, isFavorite, toggleFavorite } from '../../lib/favorites';
import { Icon } from '../Icon';
import { Button } from '../ui/button';
import { api, ApiError } from '../../lib/api';
import { hubApi, learnApi, type HubDecision, type HubItem } from '../../lib/hub-api';
import { navigate } from '../../lib/router';
import { platform } from '../../platform';
import { categoryLabel, dayLabel, hostOf, itemIcon, originLabel, originPath, safeHref } from '../../lib/hub';
import { Linkify } from '../Linkify';
import { IS_EN } from '../../lib/locale';

const LearnedRules = lazy(() => import('./LearnedRules'));
const OcrText = lazy(() => import('../OcrText'));

/** #5517 п. 13: заголовок, собранный раньше с датой «12/19», читаем как «Dec 19». */
function hubTitle(t: string): string {
  if (!IS_EN) return t;
  return t.replace(/(^|[\s,(—-])(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])(?=$|[\s,.)—-])/g, (_, a: string, m: string, d: string) => `${a}${new Date(2024, Number(m) - 1, Number(d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`);
}

/** Текст ошибки сервера по-русски, без кодов. */
export function errText(e: unknown, fallback: string): string {
  return e instanceof ApiError && e.message ? e.message : fallback;
}

/**
 * Открыть запись: ссылку — в новой вкладке (только http/https), файл — скачать.
 * Файлы лежат за авторизацией, поэтому обычная ссылка на них дала бы 401.
 */
export async function openHubItem(item: HubItem): Promise<void> {
  if (item.kind === 'file' && item.fileId) {
    const blob = await api.authedBlob(`/api/files/${item.fileId}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = item.fileName ?? item.title; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return;
  }
  const href = safeHref(item.url);
  if (href) platform.openExternal(href);
}

/** Метка «ИИ»: запись положил библиотекарь; в подсказке — откуда он её взял. */
export function AiMark({ item, inline }: { item: Pick<HubItem, 'source' | 'origin'>; inline?: boolean }) {
  if (item.source !== 'ai') return null;
  const where = originLabel(item.origin);
  const path = originPath(item.origin);
  if (inline) {
    return (
      <span className="hub-ai-line">
        <span className="hub-ai" aria-label="Добавил ИИ"><Icon name="sparkles" size={11} /> ИИ</span>
        {path
          ? <button type="button" className="hub-linkish" onClick={() => navigate(path)}>{where}</button>
          : <span>{where}</span>}
      </span>
    );
  }
  return (
    // родная подсказка title, а не Tooltip: всплывашка Base UI в этом куске разбивала общий
    // кусок первого экрана на два и добавляла ~0,6 КБ к бюджету; в паспорте «откуда» — текстом
    <span className="hub-ai" title={`Добавил ИИ ${where}`} aria-label={`Добавил ИИ ${where}`}><Icon name="sparkles" size={11} /> ИИ</span>
  );
}

/** #5489: итог чата, созвона и ответ на вопрос читают прямо в списке, а не по ссылке. */
const READABLE = new Set(['chat', 'qa', 'meeting']);

function RowText({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 320;
  return (
    <span className="hub-row-body">
      <Linkify text={long && !all ? `${text.slice(0, 300).replace(/\s+\S*$/, '')}…` : text} />
      {long && <> <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Свернуть' : 'Показать целиком'}</button></>}
    </span>
  );
}

/** Строка записи: значок по категории, название, домен; действия — у тех, кто правит. */
export function ItemRow({ item, projectId, canEdit, compact, onPin, onEdit, onRemove, onError }: {
  item: HubItem;
  /** Проект записи — для избранного (#4765): из сайдбара откроется без похода в проект. */
  projectId?: string;
  canEdit?: boolean;
  compact?: boolean;
  onPin?: (item: HubItem) => void;
  onEdit?: (item: HubItem) => void;
  onRemove?: (item: HubItem) => void;
  onError?: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const openable = (item.kind === 'file' && !!item.fileId) || !!safeHref(item.url);
  // #4765: звёздочка «в избранное» — у каждого файла и ссылки, для всех, кто видит инфоцентр
  const [fav, setFav] = useState(() => isFavorite('file', item.id));
  useEffect(() => {
    const on = () => setFav(isFavorite('file', item.id));
    window.addEventListener(FAVORITES_CHANGED, on);
    return () => window.removeEventListener(FAVORITES_CHANGED, on);
  }, [item.id]);
  const star = () => setFav(toggleFavorite({
    kind: 'file', id: item.id, title: item.title, projectId,
    url: safeHref(item.url) ?? null, fileId: item.kind === 'file' ? item.fileId : null, fileName: item.fileName,
  }));
  const meta = [categoryLabel(item.section, item.category), item.kind === 'file' ? (item.fileName ?? 'файл') : hostOf(item.url)]
    .filter(Boolean).join(' · ');
  // #5110 (BOT_KNOWLEDGE п. 2): видно, выучил ли бот файл — и почему нет
  const learned = item.learned ?? null;
  const learnedText = !learned ? null
    : learned.status === 'learned' ? `изучен ботом${learned.at ? ` · ${new Date(learned.at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}` : ''}`
      : learned.status === 'pending' ? 'бот изучит в ближайшие минуты'
        : learned.status === 'off' ? 'не использовать: бот не отвечает по этому файлу'
          : `не прочитан: ${learned.reason ?? 'причина неизвестна'}`;
  const [learnBusy, setLearnBusy] = useState(false);
  const learnNow = async () => {
    if (!projectId) return;
    setLearnBusy(true);
    try { await hubApi.learnItem(projectId, item.id); } catch (e) { onError?.(errText(e, 'Не получилось поставить в очередь')); } finally { setLearnBusy(false); }
  };
  // #5110: слово человека — «эталон» или «не использовать»; правила, которые бот выписал из документа
  const [trust, setTrust] = useState(item.trust ?? null);
  useEffect(() => { setTrust(item.trust ?? null); }, [item.trust]);
  const [showRules, setShowRules] = useState(false);
  const mark = async (next: 'standard' | 'off' | null) => {
    const was = trust;
    setTrust(next);
    try { await learnApi.trust(item.id, next); } catch (e) { setTrust(was); onError?.(errText(e, 'Пометка не сохранилась')); }
  };
  const markable = !compact && (item.kind === 'file' || item.category === 'doc' || item.category === 'spec');
  const open = async () => {
    setBusy(true);
    try { await openHubItem(item); } catch (e) { onError?.(errText(e, 'Не удалось открыть файл')); } finally { setBusy(false); }
  };
  return (
    <li className={`hub-row${compact ? ' hub-row-compact' : ''}`}>
      <span className="hub-row-icon" aria-hidden="true"><Icon name={itemIcon(item)} size={compact ? 14 : 16} /></span>
      <span className="hub-row-main">
        {openable ? (
          <button type="button" className="hub-row-title hub-linkish" onClick={() => void open()} aria-busy={busy} title={item.url ?? item.fileName ?? item.title}>
            {hubTitle(item.title)}
          </button>
        ) : (
          <span className="hub-row-title">{hubTitle(item.title)}</span>
        )}
        {!compact && item.body && (item.kind === 'note' || READABLE.has(item.category ?? '')) && <RowText text={item.body} />}
        {!compact && meta && <span className="hub-row-meta">{meta}</span>}
        {!compact && learnedText && (
          <span className={`hub-row-meta hub-learned hub-learned-${learned?.status}`} title={learned?.status === 'learned' ? 'Бот отвечает по содержимому этого файла' : learned?.status === 'pending' ? 'Файл в очереди на изучение' : 'Содержимое файла бот не видит'}>
            {learnedText}
            {learned?.status === 'pending' && projectId && (
              <> · <button type="button" className="link-btn" disabled={learnBusy} onClick={() => void learnNow()}>изучить сейчас</button></>
            )}
          </span>
        )}
        {!compact && learned?.canRecognize && item.fileId && <Suspense fallback={null}><OcrText fileId={item.fileId} /></Suspense>}
        {markable && (trust || canEdit || !!item.rulesCount) && (
          <span className="hub-row-meta hub-marks">
            {trust === 'standard' && <span className="ui-badge ui-badge-info" title="Если файлы противоречат друг другу, бот верит этому">эталон</span>}
            {trust === 'off' && <span className="ui-badge" title="Бот не отвечает по этому файлу">не использовать</span>}
            {!!item.rulesCount && trust !== 'off' && (
              <button type="button" className="link-btn" aria-expanded={showRules} onClick={() => setShowRules(!showRules)}>{showRules ? 'скрыть правила' : `правила бота: ${item.rulesCount}`}</button>
            )}
            {canEdit && (trust
              ? <button type="button" className="link-btn" onClick={() => void mark(null)}>снять пометку</button>
              : <>
                <button type="button" className="link-btn" onClick={() => void mark('standard')} title="Если файлы противоречат друг другу, бот поверит этому">эталон</button>
                <button type="button" className="link-btn" onClick={() => void mark('off')} title="Файл устарел: бот перестанет отвечать по нему">не использовать</button>
              </>)}
          </span>
        )}
        {showRules && <Suspense fallback={null}><LearnedRules itemId={item.id} canEdit={canEdit} /></Suspense>}
        {!compact && <AiMark item={item} inline />}
      </span>
      {openable && (
        <button type="button" className={`hub-star${fav ? ' on' : ''}`} onClick={star} aria-pressed={fav}
          aria-label={fav ? `Убрать «${item.title}» из избранного` : `В избранное: ${item.title}`} title={fav ? 'Убрать из избранного' : 'В избранное'}>
          <Icon name="star" size={compact ? 12 : 14} />
        </button>
      )}
      {item.pinned && compact && <span className="hub-pinned" title="Закреплено" aria-label="Закреплено"><Icon name="pin" size={12} /></span>}
      {compact && <AiMark item={item} />}
      {!compact && canEdit && (
        <span className="hub-row-acts">
          {onPin && (
            <Button variant="ghost" size="icon-sm" aria-pressed={item.pinned} onClick={() => onPin(item)}
              aria-label={item.pinned ? 'Открепить' : 'Закрепить в колонке'} title={item.pinned ? 'Открепить' : 'Закрепить в колонке'}>
              <Icon name="pin" size={14} />
            </Button>
          )}
          {onEdit && (
            <Button variant="ghost" size="icon-sm" onClick={() => onEdit(item)} aria-label="Изменить" title="Изменить">
              <Icon name="edit" size={14} />
            </Button>
          )}
          {onRemove && (
            <Button variant="ghost" size="icon-sm" onClick={() => onRemove(item)} aria-label="Убрать" title="Убрать">
              <Icon name="trash" size={14} />
            </Button>
          )}
        </span>
      )}
    </li>
  );
}

/** Решение: дата, текст, кто сказал и переход к источнику — на секунду созвона или к сообщению. */
export function DecisionRow({ d, clamp }: { d: HubDecision; clamp?: boolean }) {
  return (
    <li className="hub-decision">
      <span className="hub-decision-date">{dayLabel(d.decidedAt)}{d.speaker ? ` · ${d.speaker}` : ''}</span>
      <span className={`hub-decision-text${clamp ? ' hub-clamp' : ''}`}>{d.text}</span>
      {d.link && (
        <button type="button" className="hub-linkish hub-decision-src" onClick={() => navigate(d.link!)}>
          {d.source === 'meeting' ? 'из созвона' : d.source === 'task' ? 'из задачи' : 'из чата'} <Icon name="chevron-right" size={12} />
        </button>
      )}
    </li>
  );
}

type Answer = Awaited<ReturnType<typeof hubApi.ask>>;

/** Вопрос про проект: ответ ИИ по документам, решениям и переписке — с источниками. */
export function AskBox({ projectId, big }: { projectId: string; big?: boolean }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [err, setErr] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = q.trim();
    if (!text || busy) return;
    setBusy(true); setErr(''); setAnswer(null);
    try { setAnswer(await hubApi.ask(projectId, text)); }
    catch (ex) { setErr(errText(ex, 'Не получилось спросить — попробуйте ещё раз')); }
    finally { setBusy(false); }
  };
  return (
    <div className={`hub-ask${big ? ' hub-ask-big' : ''}`}>
      <form className="hub-ask-form" onSubmit={(e) => void submit(e)} role="search">
        <input
          className={`ui-input ${big ? 'ui-input-md' : 'ui-input-sm'}`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Спросить про проект…"
          aria-label="Спросить про проект"
          maxLength={500}
        />
        <Button type="submit" variant="secondary" size={big ? 'icon' : 'icon-sm'} disabled={busy || !q.trim()} aria-label="Спросить" title="Спросить">
          <Icon name={busy ? 'clock' : 'search'} size={14} />
        </Button>
      </form>
      {busy && <p className="hub-hint" role="status">Ищу в документах, решениях и переписке проекта…</p>}
      {err && <p className="hub-err" role="alert">{err}</p>}
      {answer && (
        <div className="hub-answer" role="status">
          <p className="hub-answer-text">{answer.answer}</p>
          {answer.citations.length > 0 && (
            <ul className="hub-cites" aria-label="Источники">
              {answer.citations.map((c, i) => (
                <li key={i}>
                  {c.link
                    ? <button type="button" className="hub-cite" onClick={() => navigate(c.link!)} title="Открыть источник">[{i + 1}] {c.title ?? 'источник'}</button>
                    : <span className="hub-cite hub-cite-static">[{i + 1}] {c.title ?? 'источник'}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
