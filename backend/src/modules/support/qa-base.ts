import qaBaseRaw from './qa-base.data.json';
import enOverrides from './qa-base.en-overrides.json';

/**
 * База ответов QEVO-бота (QB-…, A-…) с учётом версии.
 *
 * #5263: в зарубежной версии (APP_LOCALE=en, web.qevo.app) не должно быть российских реалий —
 * «серверы в России, без VPN», 152-ФЗ, рубли, ЮKassa, Битрикс24, Telegram как канал. Перевод
 * базы делает сборка (словарь), а здесь поверх него — английские ответы для таких вопросов
 * (qa-base.en-overrides.json) и чистка упоминаний в длинных списках функций.
 */
export interface QaEntry { id: string; segment?: string; question: string; aliases?: string[]; answer: string; bucket?: string; handoff?: boolean }

type Override = { question?: string; answer?: string; hidden?: boolean };

/** Российские реалии внутри длинных английских ответов (списки функций, сравнения). */
export function scrubRu(text: string): string {
  return text
    .replace(/(?:servers|data(?: is)? stored|hosting) (?:are )?(?:located )?in Russia(?:, (?:no|without) VPN(?: needed)?)?/gi, 'servers in the EU')
    .replace(/;?\s*152-FZ(?: compliance)?\s*;?/g, (m) => (m.trim().startsWith(';') && m.trim().endsWith(';') ? ';' : ''))
    .replace(/,?\s*(?:works? )?(?:no|without) (?:a )?VPN(?: needed)?/gi, '')
    .replace(/(?:QEVO is )?(?:listed )?in the Russian software registry[^.;<]*[.;]?\s*/gi, '')
    .replace(/Russian software registry(?: and certificates)?;?\s*/gi, '')
    .replace(/\s*,\s*,/g, ',').replace(/;\s*;/g, ';').replace(/,\s*(?=[.<])/g, '');
}

export function qaBaseFor(locale: string | undefined, base: QaEntry[] = qaBaseRaw as QaEntry[], over: Record<string, unknown> = enOverrides): QaEntry[] {
  if (locale !== 'en') return base;
  const out: QaEntry[] = [];
  for (const e of base) {
    const o = over[e.id] as Override | undefined;
    if (o?.hidden) continue;
    out.push({
      ...e,
      question: o?.question ?? e.question,
      answer: o?.answer ?? scrubRu(e.answer),
      // старые формулировки вопроса вели бы к российскому ответу — у заменённого вопроса синонимов нет
      aliases: o?.question ? [] : e.aliases,
    });
  }
  return out;
}

/** База для этого сервера: русская на app.qevo.one, английская без российских реалий на web.qevo.app. */
export const QA_BASE: QaEntry[] = qaBaseFor(process.env.APP_LOCALE);
