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

/**
 * #5526: цены и оплата в английской справке бота. Справку переводит сборка вместе с рублями и
 * ЮKassa; здесь — цены сайта qevo.app и нейтральные слова об оплате.
 */
export function usdPrices(text: string): string {
  return text
    .replace(/(?:₽|RUB)\s?(4[\s\u00a0,]?788|449|399)(?!\d)/g, '$1 ₽')
    .replace(/(?<!\d)399\s*(?:₽|rubles?|RUB)/gi, '$$5')
    .replace(/(?<!\d)449\s*(?:₽|rubles?|RUB)/gi, '$$6')
    .replace(/(?<!\d)4[\s\u00a0,]?788\s*(?:₽|rubles?|RUB)/gi, '$$60')
    .replace(/[^.\n]*\b(?:YooKassa|YuKassa|ЮKassa)\b[^.\n]*\.?/gi, (m) => `${/^\s/.test(m) ? ' ' : ''}Online card payment is being set up. For an invoice, write to us via “Help and bot”.`)
    .replace(/(Online card payment is being set up\. For an invoice, write to us via “Help and bot”\.)(?:\s*\1)+/g, '$1');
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

/**
 * #5309, п. 3: база с заменами из «Обучения агента» (bot_texts, kind=qa): правка ответа по id,
 * скрытие (hidden), новый вопрос — новый id. Порядок исходной базы сохраняется, новые — в конце.
 */
export function qaMerged(over: Map<string, Record<string, unknown>>, base: QaEntry[] = QA_BASE): QaEntry[] {
  if (!over.size) return base;
  const out: QaEntry[] = [];
  const seen = new Set<string>();
  const apply = (id: string, e: QaEntry | null): QaEntry | null => {
    const o = over.get(id);
    if (!o) return e;
    if (o.hidden === true) return null;
    const merged: QaEntry = {
      id, segment: String(o.segment ?? e?.segment ?? 'Обучение агента'),
      question: String(o.question ?? e?.question ?? ''), answer: String(o.answer ?? e?.answer ?? ''),
      aliases: Array.isArray(o.aliases) ? (o.aliases as unknown[]).map(String) : (e?.aliases ?? []),
      handoff: typeof o.handoff === 'boolean' ? o.handoff : (e?.handoff ?? false),
    };
    return merged.question && merged.answer ? merged : e;
  };
  for (const e of base) { seen.add(e.id); const m = apply(e.id, e); if (m) out.push(m); }
  for (const id of over.keys()) if (!seen.has(id)) { const m = apply(id, null); if (m) out.push(m); }
  return out;
}

