import { allowedWhenReadOnly, amountValue, effective, extendPeriod, moveFor, movePrice, moveReady, noticeDue, periodLabel, periodPrice, PriceMove, SubRow, trialGrantBlock, trialGrantEnd } from './billing-rules';

const day = 86_400_000;
const now = new Date('2026-10-30T12:00:00Z');
const ago = (d: number) => new Date(now.getTime() - d * day);
const later = (d: number) => new Date(now.getTime() + d * day);
const row = (p: Partial<SubRow>): SubRow => ({ status: 'TRIAL', plan_code: null, trial_ends_at: null, current_period_end: null, complimentary: false, ...p });

describe('подписка: действующее состояние', () => {
  it('новая компания без строки — 14 дней пробного', () => {
    const e = effective(null, ago(3), now);
    expect(e.status).toBe('TRIAL');
    expect(e.until!.getTime()).toBe(ago(3).getTime() + 14 * day);
  });
  it('пробный кончился — 3 дня льготы, потом только чтение', () => {
    expect(effective(null, ago(15), now)).toMatchObject({ status: 'GRACE', writable: true });
    expect(effective(null, ago(18), now)).toMatchObject({ status: 'READ_ONLY', writable: false });
  });
  it('оплаченный период важнее пробного', () => {
    expect(effective(row({ current_period_end: later(10) }), ago(100), now)).toMatchObject({ status: 'ACTIVE', writable: true });
    expect(effective(row({ current_period_end: ago(1) }), ago(100), now).status).toBe('GRACE');
    expect(effective(row({ current_period_end: ago(4) }), ago(100), now).status).toBe('READ_ONLY');
  });
  it('«вечные» и площадка — без ограничений', () => {
    expect(effective(row({ complimentary: true }), ago(900), now)).toMatchObject({ status: 'ACTIVE', complimentary: true });
    expect(effective(null, ago(900), now, true).writable).toBe(true);
  });
  it('продление пробного вендором', () => {
    expect(effective(row({ trial_ends_at: later(5) }), ago(60), now).status).toBe('TRIAL');
  });
});

describe('подписка: деньги и сроки', () => {
  it('продление от конца текущего периода, если он не прошёл', () => {
    expect(extendPeriod(later(5), now).toISOString().slice(0, 10)).toBe('2026-12-04');
    expect(extendPeriod(ago(5), now).toISOString().slice(0, 10)).toBe('2026-11-30');
    expect(extendPeriod(null, now).toISOString().slice(0, 10)).toBe('2026-11-30');
  });
  it('сумма для ЮKassa', () => {
    expect(amountValue('990')).toBe('990.00');
    expect(amountValue(1234.5)).toBe('1234.50');
  });
  it('уведомления — по одному на событие', () => {
    const e = effective(null, ago(12), now);
    const key = noticeDue(e, {}, now, 'p1');
    expect(key).toBe('trial_3d:p1');
    // #5545: о пробном пишет Евгения — прежние письма о нём молчат, остальные идут
    expect(noticeDue(e, {}, now, 'p1', true)).toBeNull();
    expect(noticeDue(effective(null, ago(20), now), {}, now, 'p1', true)).toBe('read_only:p1');
    expect(noticeDue(e, { [key!]: true }, now, 'p1')).toBeNull();
    expect(noticeDue(effective(null, ago(20), now), {}, now, 'p1')).toBe('read_only:p1');
    expect(noticeDue(effective(row({ complimentary: true }), ago(1), now), {}, now, 'p')).toBeNull();
  });
  it('#5704: не платил — после пробного «Не оплачен» не приходит; не входил — не приходит ничего', () => {
    const grace = effective(null, ago(15), now);
    const ro = effective(null, ago(20), now);
    const trial = effective(null, ago(12), now);
    for (const entered of [true, false]) for (const e of [grace, ro, trial]) expect(noticeDue(e, {}, now, 'p', true, { never: true, entered })).toBeNull();
    // письма Евгении выключены (web.qevo.app): вошедшему — прежние, не входившему — ничего
    expect(noticeDue(grace, {}, now, 'p', false, { never: true, entered: true })).toBe('grace:p');
    for (const e of [grace, ro, trial]) expect(noticeDue(e, {}, now, 'p', false, { never: true, entered: false })).toBeNull();
    // платил и не продлил — письма об оплате как раньше
    const paid = effective(row({ current_period_end: ago(1) }), ago(100), now);
    expect(noticeDue(paid, {}, now, 'p', true, { never: false, entered: true })).toBe('grace:p');
  });
  it('в «только чтении» проходят вход, оплата и поддержка', () => {
    expect(allowedWhenReadOnly('GET', '/api/projects')).toBe(true);
    expect(allowedWhenReadOnly('POST', '/api/billing/checkout')).toBe(true);
    expect(allowedWhenReadOnly('POST', '/api/auth/login')).toBe(true);
    expect(allowedWhenReadOnly('POST', '/api/tasks')).toBe(false);
  });
});

describe('перевод на новую цену (§5.4)', () => {
  const mv = (o: Partial<PriceMove>): PriceMove => ({ id: '1', plan_code: 'pro', to_version: 3, price_month_rub: '1490.00', price_year_rub: null, apply_from: '2026-12-01', ...o });
  const sub = { plan_code: 'pro', plan_version: 2, period_months: 1 };
  const dec5 = new Date('2026-12-05T10:00:00Z');

  it('касается продления не раньше даты перевода и только старой версии того же тарифа', () => {
    expect(moveFor(sub, dec5, [mv({})])?.id).toBe('1');
    expect(moveFor(sub, new Date('2026-11-20T10:00:00Z'), [mv({})])).toBeNull();
    expect(moveFor({ ...sub, plan_version: 3 }, dec5, [mv({})])).toBeNull();
    expect(moveFor({ ...sub, plan_code: 'basic' }, dec5, [mv({})])).toBeNull();
    expect(moveFor({ ...sub, plan_version: null }, dec5, [mv({})])?.id).toBe('1'); // подписки до 0222
  });

  it('годовую — только если у новой версии есть цена за год; из нескольких — самая свежая', () => {
    expect(moveFor({ ...sub, period_months: 12 }, dec5, [mv({})])).toBeNull();
    const y = mv({ id: '2', to_version: 4, price_year_rub: '14900.00' });
    expect(moveFor({ ...sub, period_months: 12 }, dec5, [mv({}), y])?.id).toBe('2');
    expect(movePrice(y, 12)).toBe(14900);
    expect(movePrice(y, 1)).toBe(1490);
  });

  it('новую цену списываем, только если письмо ушло за 14 дней', () => {
    expect(moveReady('2026-11-20T10:00:00Z', dec5)).toBe(true);
    expect(moveReady('2026-11-25T10:00:00Z', dec5)).toBe(false);
    expect(moveReady(undefined, dec5)).toBe(false);
    expect(moveReady(true, dec5)).toBe(false);
  });
});

describe('срок оплаты в месяцах (19.11.2026)', () => {
  it('1–11 месяцев — цена месяца × месяцы, без скидки; год — годовая цена', () => {
    expect(periodPrice(990, 9900, 1)).toBe(990);
    expect(periodPrice(990, 9900, 3)).toBe(2970);
    expect(periodPrice(990, 9900, 11)).toBe(10890);
    expect(periodPrice(990, 9900, 12)).toBe(9900);
    expect(periodPrice(990, null, 12)).toBe(11880);
    expect(periodPrice(990, 9900, 0)).toBe(990);
    expect(periodPrice(990, 9900, 40)).toBe(9900);
  });
  it('подпись срока склоняется', () => {
    expect([1, 2, 5, 11, 12].map(periodLabel)).toEqual(['1 месяц', '2 месяца', '5 месяцев', '11 месяцев', '1 год']);
  });
});

describe('#5671: новые 14 дней пробного', () => {
  it('закончившийся — 14 дней от сегодня, компания снова на пробном', () => {
    const to = trialGrantEnd(ago(5), now);
    expect(to).toEqual(later(14));
    expect(effective(row({ trial_ends_at: to }), ago(40), now)).toMatchObject({ status: 'TRIAL', until: to, writable: true });
  });
  it('идущий — тоже 14 дней от сегодня, но дату назад не двигаем', () => {
    expect(trialGrantEnd(later(3), now)).toEqual(later(14));
    expect(trialGrantEnd(later(30), now)).toEqual(later(30));
  });
  it('платившим, бесплатным и площадке — отказ с причиной', () => {
    expect(trialGrantBlock(null, now)).toBeNull();
    expect(trialGrantBlock(row({ trial_ends_at: ago(9) }), now)).toBeNull();
    expect(trialGrantBlock(row({ current_period_end: later(9) }), now)).toContain('оплаченный');
    expect(trialGrantBlock(row({ current_period_end: ago(9) }), now)).toContain('платила');
    expect(trialGrantBlock(row({ complimentary: true }), now)).toContain('бесплатный');
    expect(trialGrantBlock(null, now, true)).toContain('Площадке');
  });
});
