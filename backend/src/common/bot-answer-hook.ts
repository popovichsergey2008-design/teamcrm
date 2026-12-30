/**
 * Вопрос QEVO-боту из Telegram (#5723 п. 5: «найди последнее сообщение о новом лиде»).
 * Через реестр, как у календаря: Telegram не зависит от модуля бота, а тот — от Telegram.
 * Права и поиск — те же, что у бота в приложении.
 */
export interface BotAnswer { text: string; links: { title: string; url: string }[] }
type Handler = (tenantId: string, user: { userId: string; role: string }, text: string) => Promise<BotAnswer>;

let handler: Handler | null = null;
export function setBotAnswer(fn: Handler): void { handler = fn; }

/** null — бота в этом процессе нет. Отказ (лимит, бот выключен) приходит исключением с понятным текстом. */
export async function askBot(tenantId: string, user: { userId: string; role: string }, text: string): Promise<BotAnswer | null> {
  return handler ? handler(tenantId, user, text) : null;
}
