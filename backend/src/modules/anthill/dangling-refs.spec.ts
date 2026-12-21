import { dropOrphanRefs, dropTechLines } from './anthill.service';

describe('#5341: ссылки на источники без источника', () => {
  it('«[5]» при трёх источниках убирается, «[2]» остаётся', () => {
    expect(dropOrphanRefs('Откройте настройки [2]. Подробнее в справке [5].', 3)).toBe('Откройте настройки [2]. Подробнее в справке.');
  });
  it('без источников — все метки убираются', () => {
    expect(dropOrphanRefs('Ответ [1] и [3]', 0)).toBe('Ответ и');
  });
});

describe('#5398 п. 2: служебные строки в ответе', () => {
  it('«---» и «Sources: …» убираются', () => {
    expect(dropTechLines('**Done · 2**\n- #1 A\n\n---\nSources: work report data [1–10]')).toBe('**Done · 2**\n- #1 A');
    expect(dropTechLines('Ответ.\n\n—\nИсточники: [1] Задача')).toBe('Ответ.');
  });
  it('обычный текст не трогаем', () => {
    expect(dropTechLines('- пункт — с тире\nИсточник света: лампа')).toBe('- пункт — с тире\nИсточник света: лампа');
  });
});

describe('#5413 п. 2: кавычки в EN', () => {
  it('«» → “”', () => {
    const { enQuotes } = jest.requireActual('./anthill.service');
    expect(enQuotes('Open «Profile» → «Notifications»', true)).toBe('Open \u201CProfile\u201D → \u201CNotifications\u201D');
    expect(enQuotes('«Профиль»', false)).toBe('«Профиль»');
  });
});
