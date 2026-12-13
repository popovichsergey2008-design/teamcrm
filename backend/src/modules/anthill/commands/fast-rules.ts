/**
 * #5118, волна 1, п. 2: команды по разделам — без планировщика-модели.
 *
 * «Мой день», «что ждёт меня», «кто перегружен», «моя реферальная ссылка» — просьбы с
 * понятным смыслом. Планировать их моделью значит ждать лишние секунды и иногда получать
 * не тот инструмент. Здесь фраза правилами превращается в ТОТ ЖЕ инструмент, которым
 * пользуются страницы разделов (цифры одинаковые), а модель только формулирует ответ.
 *
 * Чистая функция: фраза → что сделать. Исполняет AnthillService.
 */
import { norm } from './nav-rules';

export type FastCommand =
  /** инструмент чтения (или пишущий — тогда карточка подтверждения, как обычно) */
  | { kind: 'tool'; tool: string; params: Record<string, unknown>; status?: string }
  /** действие в самом приложении: кнопка, которую нажимает человек */
  | { kind: 'ui'; action: 'support' | 'call' | 'connect_mail'; text: string; label: string }
  /** переключить пространство — ищется по имени в NavService */
  | { kind: 'space'; name: string }
  /** свой статус присутствия — ставится сразу */
  | { kind: 'status'; status: 'busy' | 'away' | null; said: string };

const BOT = /^(?:(?:qevo\s*bot|кево\s*бот|кевабот|бот)[\s,.!]*)?(?:пожалуйста\s+)?/;
const clean = (text: string) => norm(text).replace(BOT, '').replace(/(?:\s+(?:пожалуйста|плиз))+$/, '').trim();

/** Длительность словами → минуты: «час», «полчаса», «40 минут». */
function minutes(s: string | undefined): number {
  if (!s) return 60;
  if (/полчаса|30 мин/.test(s)) return 30;
  if (/полтора/.test(s)) return 90;
  const m = /(\d{1,3})\s*(мин|минут)/.exec(s);
  if (m) return Math.max(10, Math.min(480, Number(m[1])));
  const h = /(\d)\s*час/.exec(s);
  if (h) return Number(h[1]) * 60;
  return 60;
}

/** Статус словами: «фокус»/«занят»/«не беспокоить» → busy, «отошёл»/«обед» → away, «свободен» → снять. */
export function statusOf(s: string): 'busy' | 'away' | null | undefined {
  const t = norm(s);
  if (/фокус|занят|не беспокоить|работа|сосредоточ|dnd/.test(t)) return 'busy';
  if (/отош|перерыв|обед|отдых|away|нет на месте/.test(t)) return 'away';
  if (/свободен|свободна|доступен|доступна|на месте|снять|сними|убери|сбрось|обычн|нет/.test(t)) return null;
  return undefined;
}

/** Календарный день в поясе человека со сдвигом: «сегодня», «завтра» — датой YYYY-MM-DD. */
export function localDay(now: Date, tz: string, plusDays = 0): string {
  const d = new Date(now.getTime() + plusDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (k: string) => parts.find((x) => x.type === k)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// eslint-disable-next-line complexity
export function fastCommand(text: string, role: string, when: { now: Date; tz: string } = { now: new Date(), tz: 'Europe/Moscow' }): FastCommand | null {
  const t = clean(text);
  if (!t || t.length > 120) return null;
  const boss = role === 'owner' || role === 'manager';
  const today = localDay(when.now, when.tz);
  const tomorrow = localDay(when.now, when.tz, 1);
  let m: RegExpExecArray | null;

  // ── Фокус дня ──
  // п. 6: «Мой день» — одной карточкой: часы, 3 главных дела, кто на месте (без модели)
  if (/^(мой день|что у меня сегодня|что сегодня|что на сегодня|план (на )?(день|сегодня)|что сделать первым|с чего (мне )?начать|что первым)$/.test(t)) {
    return { kind: 'tool', tool: 'my_day_card', params: {} };
  }
  if (/^(утренний брифинг|брифинг|сводка дня)$/.test(t)) return { kind: 'tool', tool: 'my_day', params: { kind: 'morning' } };
  if (/^(итоги дня|что я сделал сегодня|вечерний (брифинг|итог))$/.test(t)) return { kind: 'tool', tool: 'my_day', params: { kind: 'evening' } };
  // #5222: состав команды и статусы — без модели
  if (/^(кто (у нас )?в команде|кто у нас (в команде|работает)|состав команды|кто в пространстве|сотрудники|наша команда)$/.test(t)) return { kind: 'tool', tool: 'team_people', params: {} };
  if (/^(какой (у меня|мой) (сейчас )?статус|мой статус|какой у меня сейчас статус)$/.test(t)) return { kind: 'tool', tool: 'team_people', params: { who: 'я' } };
  if ((m = /^(?:какой|какой сейчас) статус (?:у )?(.+)$/.exec(t)) || (m = /^статус (?:у )?(.+)$/.exec(t))) return { kind: 'tool', tool: 'team_people', params: { who: m[1].trim() } };
  if (/^(кто (сейчас )?(свободен|свободна|на месте|онлайн|в сети|доступен)|кто (сейчас )?занят|кто работает)$/.test(t)) {
    return { kind: 'tool', tool: 'team_status', params: { question: t } };
  }

  // ── Входящие ──
  if (/^(что (меня )?ждет( меня)?|что ждет моего решения|что ждут от меня|ждут (моего )?решения|что на проверке|что мне проверить|что проверить|очередь решений|что у меня на проверке)$/.test(t)) {
    return { kind: 'tool', tool: 'waiting_for_me', params: {} };
  }

  // ── Проекты и задачи ──
  if (/^(мои задачи|что у меня по задачам|мои дела|список моих задач)$/.test(t)) return { kind: 'tool', tool: 'search_tasks', params: { scope: 'mine' } };
  // #5129: те же числа, что у «Фокуса дня» в меню, — без модели
  if (/^(мои задачи на сегодня|задачи на сегодня|что у меня на сегодня по задачам|что сдавать сегодня)$/.test(t)
    || /^сколько (у меня |мне )?(задач|дел)\S*( у меня)? (со сроком |на )?сегодня$/.test(t)) return { kind: 'tool', tool: 'tasks_today', params: {} };
  if (/^(мои задачи на неделю|задачи на неделю|что на этой неделе)$/.test(t)) return { kind: 'tool', tool: 'search_tasks', params: { scope: 'mine', due: 'week' } };
  if (/^(что я поручил|мои поручения|что я делегировал|поставленные мной)$/.test(t)) return { kind: 'tool', tool: 'search_tasks', params: { scope: 'delegated' } };
  // #5222: «найди задачю про шапку сайта» — поиск задач по словам, без модели
  if ((m = /^(?:найди|найти|поищи|ищи)\s+задач\S*\s+(?:про|о|об|по)\s+(.+)$/.exec(t))) return { kind: 'tool', tool: 'search_tasks', params: { q: m[1].trim(), scope: 'all' } };
  if (/^(мои просрочки|что (у меня )?просрочено|что горит у меня|просроченные)$/.test(t)) return { kind: 'tool', tool: 'search_tasks', params: { scope: 'mine', due: 'overdue' } };
  if ((m = /^(?:что горит|просрочки|что просрочено)(?: (?:в|по) проекте? (.+))?$/.exec(t))) {
    return m[1] ? { kind: 'tool', tool: 'search_tasks', params: { scope: 'all', due: 'overdue', project: m[1] } } : { kind: 'tool', tool: 'search_tasks', params: { scope: boss ? 'all' : 'mine', due: 'overdue' } };
  }

  // ── Чаты и встречи ──
  if (/^(что я пропустил( за (вчера|сегодня|день|неделю|выходные))?|что пропустил|что нового в чатах|непрочитанное)$/.test(t)) return { kind: 'tool', tool: 'whats_missed', params: {} };
  if (/^(итоги (последнего |последней )?(созвона|встречи|мита|планерки)|что решили на (последней |последнем )?(встрече|созвоне|мите)|последний созвон|протокол (последней )?встречи)$/.test(t)) {
    return { kind: 'tool', tool: 'search_meetings', params: {} };
  }
  // #5239: команда конкретного проекта — участники проекта, а не вся компания
  if ((m = /^(?:позвони|набери|созвон с|собери на созвон|собери)\s+(?:команд\S*\s+)?проект\S*\s+(.+?)(?:\s+на созвон)?$/.exec(t))) return { kind: 'tool', tool: 'call_project_team', params: { project: m[1].trim() } };
  if (/^(позвони команде|созвон с командой|позвони всем|собери команду на созвон|собери всех)$/.test(t)) {
    return { kind: 'ui', action: 'call', text: 'Зову команду в созвон — нажмите, и звонок начнётся.', label: 'Позвонить команде' };
  }
  if (/^((дай |сделай |создай |нужна )?гостев\S+ ссылк\S*( на созвон| для клиента)?|ссылк\S* для гостя|ссылк\S* на созвон для гостя)$/.test(t)) return { kind: 'tool', tool: 'guest_link', params: {} };

  // ── Календарь ──
  if ((m = /^(?:найди|подбери|есть ли|когда)\s+(?:свободн\S+\s+)?(?:окно|слот|время)(?:\s+на\s+(.+?))?(?:\s+(?:сегодня|завтра|на неделе|на этой неделе))?$/.exec(t))) {
    return { kind: 'tool', tool: 'find_slots', params: { duration: minutes(m[1]), ...(/завтра/.test(t) ? { from: tomorrow } : {}) } };
  }
  if (/^((дай |моя |скинь |пришли )?ссылк\S* (для|на) запис\S*( ко мне)?|запись ко мне|ссылка для бронирования)$/.test(t)) return { kind: 'tool', tool: 'booking_link', params: {} };
  if (/^(мои встречи( сегодня| на сегодня)?|что у меня в календаре( сегодня)?|встречи сегодня|какие встречи сегодня)$/.test(t)) return { kind: 'tool', tool: 'my_events', params: { from: today, to: today } };
  if (/^(мои встречи завтра|что завтра в календаре|встречи завтра|какие встречи завтра)$/.test(t)) return { kind: 'tool', tool: 'my_events', params: { from: tomorrow, to: tomorrow } };
  if (/^(мои встречи на неделе|встречи на неделе|что на неделе в календаре)$/.test(t)) return { kind: 'tool', tool: 'my_events', params: { from: today } };

  // ── AI-агент ──
  if (/^(что зависло|что застряло|зависшие обещания|что висит)$/.test(t)) return { kind: 'tool', tool: 'secretary_inbox', params: {} };
  if (/^(кто что обещал|обещания|кто мне что обещал|что мне обещали)$/.test(t)) return { kind: 'tool', tool: 'secretary_inbox', params: {} };
  if (/^(кто (мне )?не ответил|без ответа|мои вопросы без ответа)$/.test(t)) return { kind: 'tool', tool: 'unanswered', params: {} };

  // ── Пульс команды ──
  if (/^(как дела у команды|как команда|пульс команды|пульс|что с командой|здоровье команды|как идут дела)$/.test(t)) return { kind: 'tool', tool: 'team_pulse', params: {} };
  if (/^(кто перегружен|кого разгрузить|у кого перегруз|нагрузка команды|кто свободнее)$/.test(t)) return { kind: 'tool', tool: 'team_pulse', params: {} };
  if ((m = /^когда (?:мы )?(?:закончим|сдадим|завершим)(?: проект)?(?: (.+))?$/.exec(t))) {
    return m[1] ? { kind: 'tool', tool: 'get_project', params: { project: m[1] } } : { kind: 'tool', tool: 'team_pulse', params: {} };
  }

  // ── Новости ──
  if (/^(что нового|новости( компании)?|что важного( сегодня| произошло)?|хайлайт дня|что происходит)$/.test(t)) return { kind: 'tool', tool: 'news_today', params: {} };

  // ── Личный кабинет ──
  if (/^((пригласи|пригласить|добавь|добавить) (сотрудника|человека|коллегу|нового сотрудника|в команду)|ссылк\S* (для )?приглашени\S*|дай ссылку (на )?приглашени\S*|приглашение в команду)$/.test(t)) {
    return { kind: 'tool', tool: 'invite_link', params: { role: 'member' } };
  }
  if (/^(подключи(ть)? почту|подключение почты|привяжи почту)$/.test(t)) return { kind: 'ui', action: 'connect_mail', text: 'Почта подключается в пару шагов — нажмите кнопку.', label: 'Подключить почту' };
  if (/^((выключи|отключи|убери) уведомлени\S* (на ночь|ночью)|тихие часы|включи тихие часы|не беспокоить ночью|ночной режим|тишина ночью)$/.test(t)) return { kind: 'tool', tool: 'quiet_hours', params: { on: true } };
  if (/^((включи|верни) уведомлени\S* (на ночь|ночью)|выключи тихие часы|убери тихие часы)$/.test(t)) return { kind: 'tool', tool: 'quiet_hours', params: { on: false } };
  if (/^(мой тариф|какой у меня тариф|тариф|подписка|моя подписка|сколько я плачу|до какого числа оплачено|когда оплата)$/.test(t)) return { kind: 'tool', tool: 'my_plan', params: {} };

  // ── Партнёрская программа (#5219): раньше уходила в «рефералку» — «денежных выплат нет» ──
  if (/партн[её]р|партн[её]рск/.test(t) && !/стать партн|заявк/.test(t)) return { kind: 'tool', tool: 'partner_program', params: {} };

  // ── #5239: фокус-таймер, плановая дата проекта, расход ИИ ──
  if (/^(?:запусти|включи|начни|поставь|стартуй|старт)\s+(?:мне\s+)?(?:фокус|помидор|таймер фокуса|фокус таймер|глубокую работу)(?:\s|$)/.test(t)) {
    const mm = /(\d{1,3})\s*мин/.exec(t);
    const min = mm ? Number(mm[1]) : /полчаса/.test(t) ? 30 : /полтора час/.test(t) ? 90 : /(\d)\s*час/.test(t) ? Number(/(\d)\s*час/.exec(t)![1]) * 60 : /(?:^|\s)час(?:\s|$)/.test(t) ? 60 : 25;
    const task = /(?:по|для|на)\s+задач\S*\s+(.+)$/.exec(t)?.[1]?.trim();
    return { kind: 'tool', tool: 'focus_start', params: { minutes: Math.max(5, Math.min(120, min)), ...(task ? { task } : {}) } };
  }
  if ((m = /^(?:поставь|задай|установи|назначь|измени|перенеси|сделай)\s+(?:плановую дату|плановый срок|срок|дату)\s+(?:для\s+)?проект\S*\s+(.+?)\s+(?:на|до)\s+(.+)$/.exec(t))) {
    return { kind: 'tool', tool: 'project_target_date', params: { project: m[1].trim(), date: m[2].trim() } };
  }
  if ((m = /^(?:убери|сними|удали)\s+(?:плановую дату|плановый срок|срок)\s+(?:у\s+)?проект\S*\s+(.+)$/.exec(t))) return { kind: 'tool', tool: 'project_target_date', params: { project: m[1].trim(), date: null } };
  if (/^(сколько (ии|токенов|токенов ии) (израсходовано|потрачено|осталось|ушло|использовано|израсходовали|потратили)|сколько осталось токенов( ии)?|расход ии|расход токенов|покажи расход ии|остаток токенов|лимит ии|сколько у нас токенов)$/.test(t)) {
    return { kind: 'tool', tool: 'ai_usage', params: {} };
  }

  // ── Рефералка ──
  if (/^((моя |дай |скинь )?реферальн\S+ ссылк\S*|рефералка|реферал|ссылка для друзей|пригласи(ть)? (другую )?команду|пригласить команду)$/.test(t)) return { kind: 'tool', tool: 'referral', params: {} };
  if (/^(сколько я заработал|мои начисления|бонус за команду|сколько (мне )?начислено|мои бонусы)$/.test(t)) return { kind: 'tool', tool: 'referral', params: {} };

  // ── Сайдбар ──
  if ((m = /^(?:переключи(?:сь)?|перейди|смени|поменяй)\s+(?:на\s+|в\s+)?(?:пространство|организацию|компанию|аккаунт|команду)\s+(?:на\s+)?(.+)$/.exec(t))) return { kind: 'space', name: m[1].trim() };
  if ((m = /^(?:поставь|постав|установи|включи|сделай|смени|поменяй|сними|убери)\s+(?:мне\s+|мой\s+)?статус(?:\s+(?:на\s+)?(.+))?$/.exec(t))) {
    const st = statusOf(m[1] ?? (/сними|убери/.test(t) ? 'снять' : ''));
    if (st !== undefined) return { kind: 'status', status: st, said: m[1] ?? 'снять' };
  }
  if (/^(я (занят|в фокусе|отошел|отошла|свободен|свободна)|не беспокоить)$/.test(t)) {
    const st = statusOf(t);
    if (st !== undefined) return { kind: 'status', status: st, said: t };
  }
  if (/^(позови инженера|позвать инженера|нужен инженер|нужна помощь инженера|помощь инженера|поддержка|служба заботы|инженер|позови человека|живой человек)$/.test(t)) {
    return { kind: 'ui', action: 'support', text: 'Зову инженера — он ответит в течение 30 секунд.', label: 'Позвать инженера · 30 сек' };
  }
  return null;
}

/** Подпись этапа для новых инструментов (как STATUS_OF у остальных). */
export const FAST_STATUS: Record<string, string> = {
  waiting_for_me: 'Смотрю, что ждёт вашего решения…', my_plan: 'Смотрю тариф…', referral: 'Смотрю приглашения…', partner_program: 'Смотрю условия партнёров…', team_people: 'Смотрю команду…', tasks_today: 'Считаю задачи на сегодня…', my_day_card: 'Собираю ваш день…',
  booking_link: 'Беру ссылку для записи…', my_events: 'Смотрю календарь…', secretary_inbox: 'Собираю обещания…', news_today: 'Собираю новости…',
  search_tasks: 'Ищу задачи…', get_project: 'Смотрю проект…',
  call_project_team: 'Смотрю команду проекта…', ai_usage: 'Считаю расход ИИ…',
};
