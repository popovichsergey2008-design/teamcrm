import { kbForReferral } from '../knowledge/platform-kb-referral';
import { QA_BASE, qaMerged } from '../support/qa-base';
import { companyBonusLetter } from './billing-letters';
import { onCompanyReferralLive, pickReferralText, referralBlock, ReferralFacts, setCompanyReferralLive } from './company-referral';

const facts = (p: Partial<ReferralFacts> = {}): ReferralFacts => ({
  company_id: '2', referrer_id: '1', company_test: false, referrer_test: false, partner: false, own_staff: false, same_domain: false, known: false, paid: true, ...p,
});

describe('#5755: месяц за приведённую компанию', () => {
  afterEach(() => setCompanyReferralLive(false));

  it('засчитывается новая компания; свои, второе пространство, уже работавшие и партнёрские — нет', () => {
    expect(referralBlock(facts())).toBeNull();
    expect(referralBlock(facts({ own_staff: true }))).toBe('own_staff');
    expect(referralBlock(facts({ same_domain: true }))).toBe('same_company');
    expect(referralBlock(facts({ known: true }))).toBe('already_in');
    expect(referralBlock(facts({ partner: true }))).toBe('partner');
  });

  it('тестовая оплата не дарит месяц настоящей компании, тестовой — засчитывается', () => {
    expect(referralBlock(facts({ company_test: true }))).toBe('test');
    expect(referralBlock(facts({ company_test: true, referrer_test: true }))).toBeNull();
  });

  it('письмо: заголовок, новая дата, без названия компании', () => {
    const l = companyBonusLetter(new Date('2027-03-10T12:00:00Z'), new Date('2027-02-10T12:00:00Z'), 'https://x', true);
    expect(l.subject).toBe('+1 месяц начислен');
    expect(l.text).toContain('Срок продлён до 10 марта (было до 10 февраля)');
  });

  it('справка: до запуска прежний текст, после — новый, меток не видно', () => {
    const body = 'А\n<!-- ref:old -->\nпро 6 коллег\n<!-- /ref -->\n<!-- ref:new -->\nпро компанию\n<!-- /ref -->\nБ';
    expect(pickReferralText(body)).toBe('А\nпро 6 коллег\nБ');
    expect(pickReferralText(body, true)).toBe('А\nпро компанию\nБ');
    expect(pickReferralText('без меток', true)).toBe('без меток');
  });

  it('ответы бота меняются вместе с выключателем; правка из «Обучения агента» главнее', () => {
    const old = () => qaMerged(new Map()).filter((e) => /6 коллег|шестой коллега|пригласить в команду 6/i.test(e.answer)).map((e) => e.id);
    expect(old().length).toBeGreaterThan(0);
    const seen = jest.fn();
    onCompanyReferralLive(seen);
    setCompanyReferralLive(true);
    setCompanyReferralLive(true);
    expect(seen).toHaveBeenCalledTimes(1);
    // остаётся одно упоминание: начисленный по прежней акции месяц сохраняется
    expect(old()).toEqual(['QB-056']);
    expect(qaMerged(new Map()).length).toBe(QA_BASE.length);
    expect(qaMerged(new Map([['QB-047', { answer: 'своё' }]])).find((e) => e.id === 'QB-047')!.answer).toBe('своё');
  });

  it('база знаний: строки таблиц, раздел акции и условия партнёрам — новые; второй раз не меняет', () => {
    const qa = '| 21 | Как получить месяц бесплатно? | Пригласите 6 коллег. | Кнопка |\n| 47 · M1 ✎ | Есть реферальная программа? | Да, 6 коллег. | К |\n| 23 | Цены? | 399 | К |';
    const one = kbForReferral('qevobot_qa', qa);
    expect(one).not.toContain('6 коллег');
    expect(one).toContain('| 47 · M1 ✎ | Есть реферальная программа? | Да. Приведите в QEVO другую компанию');
    expect(one).toContain('| 23 | Цены? | 399 | К |');
    expect(kbForReferral('qevobot_qa', one)).toBe(one);

    const doc = '# Реферальная программа «+1 месяц за команду»\n\n## Коротко\n\n- Пригласите 6 коллег\n\n## Условия\n\n- шесть\n\n## Вопросы нового посетителя\n\n| M3 | Сколько? | Шесть. | К |';
    const two = kbForReferral('12_referalnaya_programma', doc);
    expect(two).toContain('Приведите в QEVO другую компанию');
    expect(two).not.toContain('- шесть');
    expect(two).toContain('| M3 | Сколько компаний нужно привести? |');
    expect(kbForReferral('12_referalnaya_programma', two)).toBe(two);
    expect(kbForReferral('01_fokus_dnya', doc)).toBe(doc);
  });
});
