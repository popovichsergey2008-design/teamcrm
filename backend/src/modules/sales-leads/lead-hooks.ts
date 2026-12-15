/**
 * #5268: события для доски лидов — реестр, а не зависимости (как chat-hooks). Регистрация,
 * оплата и «Давайте познакомимся» сообщают о себе, не зная о модуле лидов, — без петель модулей.
 */
import type { LeadInput } from './lead-rules';

type Handler<T> = (p: T) => Promise<void> | void;

const signup: Handler<{ tenantId: string; userId: string }>[] = [];
const named: Handler<{ tenantId: string }>[] = [];
const paid: Handler<{ tenantId: string }>[] = [];
const site: Handler<LeadInput>[] = [];

const fire = <T>(list: Handler<T>[], p: T) => { for (const h of list) void Promise.resolve().then(() => h(p)).catch(() => undefined); };

export const onLeadSignup = (h: Handler<{ tenantId: string; userId: string }>) => { signup.push(h); };
export const onLeadNamed = (h: Handler<{ tenantId: string }>) => { named.push(h); };
export const onLeadPaid = (h: Handler<{ tenantId: string }>) => { paid.push(h); };
export const onLeadSite = (h: Handler<LeadInput>) => { site.push(h); };

/** Зарегистрировали новое пространство (не тестовое). */
export const emitLeadSignup = (p: { tenantId: string; userId: string }) => fire(signup, p);
/** Назвали себя и пространство в «Давайте познакомимся». */
export const emitLeadNamed = (p: { tenantId: string }) => fire(named, p);
/** Пространство оплатило подписку. */
export const emitLeadPaid = (p: { tenantId: string }) => fire(paid, p);
/** Заявка с сайта или из Telegram-бота (старый приём /api/public/site/leads). */
export const emitLeadSite = (p: LeadInput) => fire(site, p);
