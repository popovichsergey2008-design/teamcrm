import { instructionTitle, splitInstructions } from './instruction-split';

describe('#5399: несколько поручений в одном сообщении', () => {
  it('три поручения через запятую и «и»', () => {
    expect(splitInstructions('Сергей, обнови баннер на главной, поправь прайс в тарифах и напиши трём партнёрам про акцию'))
      .toEqual(['обнови баннер на главной', 'поправь прайс в тарифах', 'напиши трём партнёрам про акцию']);
  });
  it('перечисление предметов — одно поручение', () => {
    expect(splitInstructions('купи хлеб, молоко и сыр')).toEqual([]);
    expect(splitInstructions('подготовь отчёт за неделю')).toEqual([]);
  });
  it('«сделайте … и проверьте …»', () => {
    expect(splitInstructions('Сделайте макет главной и проверьте мобильную версию')).toHaveLength(2);
  });
  it('название — действием в начальной форме', () => {
    expect(['обнови баннер на главной', 'поправь прайс в тарифах', 'напиши трём партнёрам про акцию', 'пришли счёт', 'сделайте макет', 'протестируй форму']
      .map(instructionTitle)).toEqual(['Обновить баннер на главной', 'Поправить прайс в тарифах', 'Написать трём партнёрам про акцию', 'Прислать счёт', 'Сделать макет', 'Протестировать форму']);
  });
});

describe('#5422 п. 4: слова срока не в названии', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  it('убираются', () => {
    const { dropDueWords } = jest.requireActual('./instruction-split');
    expect(dropDueWords('Позвонить клиенту завтра')).toBe('Позвонить клиенту');
    expect(dropDueWords('Сдать отчёт до пятницы')).toBe('Сдать отчёт');
    expect(dropDueWords('Созвон с Глебом сегодня в 15:00')).toBe('Созвон с Глебом');
    expect(dropDueWords('Обновить сайт')).toBe('Обновить сайт');
  });
});

describe('#5420: вступление перед поручениями', () => {
  it('три поручения находятся и без вступления в названиях', () => {
    const { splitInstructions } = jest.requireActual('./instruction-split');
    for (const t of [
      'Проверка #5399: Сергей, обнови баннер на главной, поправь прайс в тарифах и напиши трём партнёрам про акцию',
      'Коллеги, на сегодня: Глеб, обнови баннер на главной, поправь прайс в тарифах и напиши трём партнёрам про акцию',
      'По сайту: обнови баннер на главной, поправь прайс в тарифах и напиши трём партнёрам про акцию',
    ]) {
      const parts = splitInstructions(t);
      expect(parts).toHaveLength(3);
      expect(parts[0]).toBe('обнови баннер на главной');
    }
  });
});

describe('#5420: вступление не попадает в название', () => {
  it('stripIntro срезает вступление и обращение', () => {
    const { stripIntro } = jest.requireActual('./instruction-split');
    expect(stripIntro('Проверка #5420: Глеб, обнови баннер на главной')).toBe('обнови баннер на главной');
    expect(stripIntro('Коллеги, на сегодня: Глеб, обнови баннер')).toBe('обнови баннер');
    expect(stripIntro('По сайту: обнови баннер')).toBe('обнови баннер');
    expect(stripIntro('Обновить баннер на главной')).toBe('Обновить баннер на главной');
  });
});

describe('#5491: свой срок у каждого поручения', () => {
  const { matchPart, partDeadlines, splitInstructions } = jest.requireActual('./instruction-split');
  const now = new Date(2026, 11, 23, 10, 0); // среда
  it('пятница, без срока, завтра', () => {
    const parts = splitInstructions('По сайту: обнови раздел цен до пятницы, поправь футер и позвони клиенту завтра');
    expect(parts).toHaveLength(3);
    expect(partDeadlines(parts, now)).toEqual(['2026-12-25', null, '2026-12-24']);
  });
  it('задачи модели сопоставляются с поручениями и не по порядку', () => {
    const parts = ['обнови раздел цен до пятницы', 'поправь футер', 'позвони клиенту завтра'];
    expect(matchPart('Позвонить клиенту', 0, parts, true)).toBe(2);
    expect(matchPart('Поправить футер', 1, parts, true)).toBe(1);
    expect(matchPart('Подготовить отчёт', 0, parts, false)).toBe(-1);
  });
});
