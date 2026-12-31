/**
 * #5755: месяц за приведённую компанию вместо «6 коллег».
 *
 * Запускается выключателем в owner.qevo.one («Путь регистраций»), по умолчанию выключено:
 * до запуска у всех прежняя акция. У тестовых пространств (tenants.is_test) новая акция
 * работает и до запуска — так её и проверяют.
 */
export const COMPANY_REFERRAL_KEY = 'company_referral';
export const COMPANY_REFERRAL_MONTHS = 1;

/** `at` — когда включили впервые: с этой даты регистрации по ссылке засчитываются. */
export interface CompanyReferralSetting { on: boolean; at: string | null }
export const COMPANY_REFERRAL_OFF: CompanyReferralSetting = { on: false, at: null };

/** Почтовые сервисы и служебные адреса: одинаковый домен там не значит «та же компания». */
export const SHARED_MAIL = [
  'gmail.com', 'googlemail.com', 'mail.ru', 'internet.ru', 'bk.ru', 'inbox.ru', 'list.ru', 'xmail.ru', 'yandex.ru', 'yandex.com', 'ya.ru',
  'yandex.kz', 'yandex.by', 'narod.ru', 'rambler.ru', 'lenta.ru', 'ro.ru', 'outlook.com', 'hotmail.com', 'live.com', 'live.ru', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'yahoo.com', 'proton.me', 'protonmail.com', 'pm.me', 'aol.com', 'gmx.com', 'gmx.net', 'zoho.com',
  'mail.com', 'ukr.net', 'i.ua', 'tut.by', 'users.qevo.one', 'users.qevo.app',
];

export type ReferralOutcome = 'granted' | 'partner' | 'own_staff' | 'same_company' | 'already_in' | 'test' | 'no_term';

/** Что известно о приведённой компании — собирает репозиторий одним запросом. */
export interface ReferralFacts {
  company_id: string; referrer_id: string;
  company_test: boolean; referrer_test: boolean;
  /** пришла с кодом партнёра: по ней 20 % и скидка 5 %, месяца нет */
  partner: boolean;
  /** её владелец или руководитель состоит в пространстве пригласившего */
  own_staff: boolean;
  /** почта на том же домене компании, что у пригласившего */
  same_domain: boolean;
  /** её владелец или домен её почты уже были в QEVO до этой регистрации */
  known: boolean;
  paid: boolean;
}

/** Почему компания не засчитывается; null — засчитывается. */
export function referralBlock(f: ReferralFacts): Exclude<ReferralOutcome, 'granted' | 'no_term'> | null {
  if (f.company_test && !f.referrer_test) return 'test'; // тестовая оплата не дарит месяц настоящей компании
  if (f.partner) return 'partner';
  if (f.own_staff) return 'own_staff';
  if (f.same_domain) return 'same_company';
  if (f.known) return 'already_in';
  return null;
}

/*
  Тексты бота, справка и база знаний меняются в день запуска вместе с приложением. Им нужен
  ответ «включено ли» сразу и без базы — его держит здесь служба (company-referral.service).
*/
let live = false;
const listeners: (() => void)[] = [];
export const companyReferralLive = (): boolean => live;
export function onCompanyReferralLive(cb: () => void): void { listeners.push(cb); if (live) cb(); }
export function setCompanyReferralLive(on: boolean): void {
  const flipped = on !== live;
  live = on;
  if (flipped) for (const cb of listeners) cb();
}

/**
 * Куски справки «до запуска» и «после запуска»:
 *   <!-- ref:old -->…<!-- /ref --> и <!-- ref:new -->…<!-- /ref -->
 */
export function pickReferralText(body: string, on = live): string {
  if (!body.includes('<!-- ref:')) return body;
  return body.replace(/<!-- ref:(old|new) -->\r?\n?([\s\S]*?)<!-- \/ref -->\r?\n?/g, (_m, kind: string, text: string) => ((kind === 'new') === on ? text : ''));
}
