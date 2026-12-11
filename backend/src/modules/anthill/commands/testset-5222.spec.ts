import { matchPages, navTarget } from './nav-rules';
import { fastCommand } from './fast-rules';

/**
 * #5222, п. 4: проверочный набор BOT_TESTSET_2026-12-03.xlsx, лист «120 фраз» — строки с
 * «Нужна нейросеть: нет». Переход должен узнаваться правилами (≤0,5 с, лимит не тратится).
 * Переходы к проектам, доскам и людям (№ 21–24, 31–33) ищутся в базе — их проверяет e2e.
 */
const PAGES: [number, string, string][] = [
  [1, 'Открой Фокус дня', '/focus'],
  [2, 'перейди в фокус дня', '/focus'],
  [3, 'на главную страницу', '/focus'],
  [11, 'Открой входящие', '/inbox'],
  [12, 'во входящие, вкладка Важное', '/inbox'],
  [13, 'вхадящие', '/inbox'],
  [41, 'календарь на неделю', '/calendar?view=week'],
  [42, 'открой календарь на завтра', '/calendar?view=day&date=tomorrow'],
  [43, 'каледарь', '/calendar'],
  [51, 'Открой AI-агента', '/secretary'],
  [52, 'журнал агента', '/secretary/journal'],
  [53, 'обищания агента', '/secretary/commitments'],
  [61, 'открой черновики', '/drafts'],
  [62, 'чернавики', '/drafts'],
  [63, 'покажи черновики задач', '/drafts'],
  [71, 'пульс команды', '/radar'],
  [72, 'открой пульс, прогноз сроков', '/radar?show=forecast'],
  [73, 'пулс каманды', '/radar'],
  [81, 'открой новости', '/news'],
  [82, 'новости, вкладка опросы', '/news?filter=polls'],
  [83, 'новасти компании', '/news'],
  [91, 'открой личный кабинет', '/settings'],
  [92, 'настройки уведомлений', '/profile/notify'],
  [93, 'тарифф и оплата', '/settings/billing'],
  [101, 'открой пригласить команду', '/settings/billing'],
  [102, 'условия акции плюс месяц за команду', 'https://qevo.one/akcii/plus-mesyac-za-komandu/'],
  [103, 'рефералка', '/settings/billing'],
  [111, 'открой поиск', '/search'],
  [112, 'покажи ещё разделы', '/more'],
];

describe('#5222 набор 120 фраз: переходы без нейросети', () => {
  it.each(PAGES)('№%i «%s» → %s', (_n, phrase, path) => {
    expect(matchPages(navTarget(phrase).target, 'owner').map((h) => h.path)).toContain(path);
  });
  it('№113 «найди задачю про шапку сайта» — поиск задач без модели', () => {
    expect(fastCommand('найди задачю про шапку сайта', 'owner', { now: new Date(), tz: 'Europe/Moscow' }))
      .toEqual({ kind: 'tool', tool: 'search_tasks', params: { q: 'шапку сайта', scope: 'all' } });
  });
  it('опечатки не цепляют чужие разделы', () => {
    expect(matchPages(navTarget('задачи Глеба').target, 'owner')).toEqual([]);
    expect(matchPages(navTarget('как дела').target, 'owner')).toEqual([]);
  });
});
