import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { useNewbie } from '../../lib/newbie';
import { startPart } from '../../lib/newbie-start';
import { Icon } from '../Icon';
import { GuideBot } from './GuideBot';
import { initial, restore, type BotState } from './flow';
import { CareStart, Faces } from './CareStart';
import './welcome.css';

/**
 * Первый запуск (#4620, «Сегодня» п.1 и «Старт» п.1–4): три слайда, карточка выбора
 * «Как запустим ваше рабочее пространство?», дальше — Qevo-бот (Кнопка 1) или окно
 * Отдела заботы с выбором, откуда переносим задачи (Кнопка 2).
 *
 * Тексты — дословно из документа заказчика. Один раз: «показано» ставим в
 * ui_prefs.welcome, как только человек выбрал путь или закрыл экран.
 *
 * Пока здесь что-то открыто, обучение (components/tour) ждёт: маркер data-tour-hold.
 */

type Phase = 'slides' | 'choice' | 'bot' | 'care' | 'off';

/** Слайды — дословно; заголовок и текст вместе дают фразу из документа целиком. */
const SLIDES: { icon: 'support' | 'mic' | 'zap'; title: string; text: string }[] = [
  { icon: 'support', title: 'Помощь быстрее мысли.', text: 'В Qevo живой инженер отвечает в чате за 30 секунд в рабочее время (пн-пт 9-21 МСК), без очередей и номеров заявок. Ночью и в выходные сразу отвечает ИИ-консьерж.' },
  { icon: 'mic', title: 'Не нужно разбираться самим.', text: 'Скажите задачу голосом за 5 секунд — мы сами создадим проекты, настроим доски, распределим роли и подключим QEVO-бота' },
  { icon: 'zap', title: 'Связь в 1 движение:', text: 'просто встряхните телефон или нажмите на островок Заботы, чтобы инженер подключился к вашему экрану по видеосвязи за 30 секунд в рабочее время' },
];
/** «Три коротких слайда (10 секунд)» — по трети на слайд. */
const SLIDE_MS = 3400;

export default function WelcomeHost({ resume = false }: {
  /** Первый показ за сеанс, а не «Быстрый старт» из меню: бот, начатый раньше, — продолжаем с того же шага. */
  resume?: boolean;
}) {
  const { user } = useAuth();
  // #4632: бот, начатый раньше (свернул, ушёл, перезагрузил), — сразу он, без слайдов
  const [start] = useState<BotState | null>(() => (resume ? restore(user?.uiPrefs?.welcome?.bot) : null));
  /*
    #4864: окно «Откуда переносим задачи?» после обновления страницы открывается снова, с
    того же шага. Пока его не прошли и не закрыли крестиком, обучение и подсказки разделов
    ждут (data-tour-hold). Раньше «показано» ставилось при входе в окно — и обновление
    страницы на этом шаге запускало обучение из 8 шагов вместо бота.
  */
  const [careOpen] = useState(() => resume && !!user?.uiPrefs?.welcome?.care);
  const [phase, setPhase] = useState<Phase>(careOpen ? 'care' : start ? 'bot' : 'slides');
  /** Бот уже начат: уходим к инженеру и возвращаемся — разговор на месте. */
  const [botOn, setBotOn] = useState(!!start);
  const saved = useRef(!!start);
  const lastBot = useRef<BotState | null>(start);
  const newbie = useNewbie(!!user && user.role !== 'client' && !user.platformStaff);

  const auto = resume && !start && !careOpen;
  useEffect(() => {
    if (auto && newbie === false) void api.saveUiPrefs({ welcome: { done: true, ...startPart() } }).catch(() => undefined);
  }, [auto, newbie]);

  if (!user || user.role === 'client' || user.platformStaff) return null;
  // #5325: новичку сначала «Создать первую задачу», слайды и выбор пути — после неё, не поверх.
  // Пока не знаем или пока задачи нет — обучение тоже ждёт (маркер).
  if (newbie !== false && phase === 'slides') return <i data-tour-hold hidden />;
  // #5591: сами поверх первой задачи слайды и «Как запустим пространство?» не открываются —
  // только по «Быстрому старту» в меню профиля
  if (auto && phase === 'slides') return null;

  const shown = () => {
    if (saved.current) return;
    saved.current = true;
    void api.saveUiPrefs({ welcome: { done: true, ...startPart() } }).catch(() => undefined);
  };
  /** Где бот остановился — ключ welcome целиком: сервер сливает ui_prefs только верхним уровнем. */
  const keep = (bot: BotState | null, care = false) => {
    lastBot.current = bot;
    saved.current = true;
    void api.saveUiPrefs({ welcome: { done: true, ...startPart(), ...(bot ? { bot } : {}), ...(care ? { care: true } : {}) } }).catch(() => undefined);
  };
  /** Окно «Откуда переносим задачи?» открыто — помним; закрыли или отправили — забываем. */
  const openCare = () => { keep(botOn ? lastBot.current : null, true); setPhase('care'); };

  return (
    <>
      {(phase === 'slides' || phase === 'choice' || phase === 'care') && <i data-tour-hold hidden />}
      {phase === 'slides' && <Slides onDone={() => setPhase('choice')} />}
      {phase === 'choice' && (
        <Choice
          // ТЗ 10.11: бот начат — сразу помним его шаг 1, иначе после обновления страницы на
          // первом шаге бот пропадал, а вместо него открывалось обучение из 8 шагов
          onSelf={() => { saved.current = true; keep(initial()); setBotOn(true); setPhase('bot'); }}
          onCare={openCare}
          onClose={() => { shown(); setPhase('off'); }}
        />
      )}
      {botOn && (
        <GuideBot
          hidden={phase !== 'bot'}
          start={start}
          onSave={keep}
          onEngineer={openCare}
          onClose={() => { keep(null); setBotOn(false); setPhase('off'); }}
        />
      )}
      {phase === 'care' && (
        <CareStart
          onClose={() => { keep(botOn ? lastBot.current : null); setPhase(botOn ? 'bot' : 'off'); }}
          onSent={() => { keep(null); setBotOn(false); setPhase('off'); }}
        />
      )}
    </>
  );
}

function Slides({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0);
  const touch = useRef<number | null>(null);
  const next = useRef<HTMLButtonElement | null>(null);
  const go = (to: number) => { if (to >= SLIDES.length) onDone(); else setI(Math.max(0, to)); };

  useEffect(() => {
    const t = window.setTimeout(() => go(i + 1), SLIDE_MS);
    return () => window.clearTimeout(t);
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { next.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onDone(); }
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const s = SLIDES[i];
  return (
    <div className="wl-layer" role="dialog" aria-modal="true" aria-label="Знакомство с Qevo">
      <div
        className="wl-slides"
        onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => {
          const from = touch.current;
          touch.current = null;
          if (from == null) return;
          const dx = e.changedTouches[0].clientX - from;
          if (Math.abs(dx) > 40) go(i + (dx < 0 ? 1 : -1));
        }}
      >
        <div className="wl-bars" aria-hidden="true">
          {SLIDES.map((_, k) => (
            <span key={k} className={k < i ? 'wl-bar-done' : k === i ? 'wl-bar-now' : ''}>
              <i key={`${k}-${i}`} style={{ animationDuration: `${SLIDE_MS}ms` }} />
            </span>
          ))}
        </div>
        <button className="wl-skip" onClick={onDone}>Пропустить</button>
        <div className="wl-slide" key={i} aria-live="polite">
          <span className="wl-slide-mark" aria-hidden="true"><Icon name={s.icon} size={34} /></span>
          <h2>{s.title}</h2>
          <p>{s.text}</p>
        </div>
        <div className="wl-slide-foot">
          <span className="wl-count">{i + 1}/{SLIDES.length}</span>
          <span className="wl-slide-acts">
            {i > 0 && <button className="ui-btn ui-btn-ghost ui-btn-md" onClick={() => go(i - 1)}>Назад</button>}
            <button ref={next} className="ui-btn ui-btn-primary ui-btn-md" onClick={() => go(i + 1)}>
              {i === SLIDES.length - 1 ? 'Начать' : 'Дальше'}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

function Choice({ onSelf, onCare, onClose }: { onSelf: () => void; onCare: () => void; onClose: () => void }) {
  const care = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { care.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="wl-layer" role="dialog" aria-modal="true" aria-labelledby="wl-choice-title">
      <div className="wl-choice">
        <button className="wl-x" onClick={onClose} title="Закрыть (Esc)" aria-label="Закрыть"><Icon name="close" size={18} /></button>
        <h2 id="wl-choice-title">Добро пожаловать в Qevo! Как запустим ваше рабочее пространство?</h2>
        <div className="wl-cards">
          {/* Кнопка 1 (обычная) */}
          <button className="wl-card wl-card-self" onClick={onSelf}>
            <span className="wl-card-mark" aria-hidden="true"><Icon name="robot" size={22} /></span>
            <b className="wl-card-title">Создам проекты и задачи сам (с умным помощником Qevo)</b>
            <span className="wl-card-text">Умный Qevo-бот задаст вам 3 быстрых вопроса, сам соберёт по ответам ваш проект и ответит на вопросы. Первая задача уже есть — перенесёт её в этот проект</span>
          </button>
          {/* Кнопка 2 (крупная яркая: пульсирующая зелёная точка и фото дежурных) */}
          <button ref={care} className="wl-card wl-card-care" onClick={onCare}>
            <span className="wl-care-top">
              <Faces max={3} />
              <span className="wl-pulse" aria-hidden="true" />
            </span>
            <b className="wl-card-title">Настройте всё за меня (бесплатно)</b>
            <span className="wl-card-text">В рабочее время инженер Отдела заботы подключится за 30 секунд, бесплатно перенесёт ваши задачи и проекты из Trello, Jira, Notion, Excel или чатов Telegram, создаст структуру папок и поможет подключить команду</span>
          </button>
        </div>
      </div>
    </div>
  );
}
