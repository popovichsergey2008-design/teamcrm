import { firstTouchOf, isTestSignup, referralCodeOf, referrerHostOf, signupAttribution, ymClientIdOf } from './signup-attribution';

describe('источник регистрации (#4804)', () => {
  it('метки — в нижнем регистре, без меток — direct', () => {
    expect(signupAttribution({ utm_source: 'Dzen', utm_medium: 'article', utm_campaign: 'protokol-planerki' }))
      .toEqual({ source: 'dzen', medium: 'article', campaign: 'protokol-planerki', content: null, term: null, referrerHost: null, referralCode: null, yclid: null, qvGo: null, firstTouch: null });
    expect(signupAttribution(undefined).source).toBe('direct');
    expect(signupAttribution({ utm_medium: 'x' }).source).toBe('direct');
  });

  it('от источника — только домен', () => {
    expect(referrerHostOf('https://www.dzen.ru/a/xyz?u=1')).toBe('dzen.ru');
    expect(referrerHostOf('vk.com')).toBe('vk.com');
    expect(referrerHostOf('javascript:alert(1)')).toBeNull();
    expect(referrerHostOf('')).toBeNull();
    expect(referrerHostOf('localhost')).toBeNull();
  });

  it('#4863: utm_term и код приглашения из ссылки сайта', () => {
    const a = signupAttribution({ utm_source: 'share', utm_term: 'Планёрка' }, 'vk.com', 'Q7K2M9');
    expect(a.term).toBe('планёрка');
    expect(a.referralCode).toBe('Q7K2M9');
    expect(referralCodeOf('<script>')).toBeNull();
    expect(referralCodeOf('ab')).toBeNull();
  });

  it('#5175: yclid, qv_go и первое касание — только известные метки', () => {
    const a = signupAttribution({
      utm_source: 'yandex', utm_medium: 'cpc', yclid: '777', qv_go: 'TG-01',
      ft_utm_source: 'Dzen', ft_qv_go: 'dzen-1', ft_yclid: '<b>', ft_email: 'a@b.ru',
    });
    expect(a).toMatchObject({ source: 'yandex', medium: 'cpc', yclid: '777', qvGo: 'tg-01', firstTouch: { utm_source: 'dzen', qv_go: 'dzen-1' } });
    expect(firstTouchOf({ utm_source: 'x' })).toBeNull();
    expect(signupAttribution({ yclid: 'a b', qv_go: '../x' })).toMatchObject({ yclid: null, qvGo: null });
  });
});

describe('тестовая регистрация по меткам (#5247)', () => {
  it('test_reg и test1 в любой метке — тест', () => {
    expect(isTestSignup({ utm_source: 'yandex', utm_campaign: 'test_reg' })).toBe(true);
    expect(isTestSignup({ ft_utm_content: 'TEST1' })).toBe(true);
    expect(isTestSignup({ yclid: 'test1' })).toBe(true);
  });
  it('обычные метки и чужие поля — не тест', () => {
    expect(isTestSignup({ utm_source: 'yandex', yclid: 'TEST_14' })).toBe(false);
    expect(isTestSignup({ note: 'test1' })).toBe(false);
    expect(isTestSignup(null)).toBe(false);
  });
});

describe('#5039: ClientID Метрики', () => {
  it('только цифры, иначе не храним', () => {
    expect(ymClientIdOf('1765432101234567890')).toBe('1765432101234567890');
    expect(ymClientIdOf('abc')).toBeNull();
    expect(ymClientIdOf(undefined)).toBeNull();
  });
});
