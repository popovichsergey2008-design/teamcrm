#!/usr/bin/env node
/*
  Машинный перевод недостающих строк словаря (английская версия my.qevo.app).

  node i18n-translate.cjs <dict.json> <source1.json> [<source2.json> …]

  source*.json — вывод `i18n.cjs extract` (строка → вид и файлы). В словарь попадают только
  строки, которых в нём ещё нет: уже переведённое не трогается и не оплачивается повторно.
  Ключ — OPENAI_API_KEY, модель — I18N_MODEL (по умолчанию gpt-4.1). Словарь пишется
  после каждой пачки: оборванный прогон продолжается с места остановки.

  Проверка ответа: те же {0}, {1}, что в исходнике; без кириллицы; пустых нет. Строка,
  не прошедшая проверку дважды, остаётся без перевода (в сборке — по-русски) и попадает
  в отчёт.
*/
const fs = require('fs');

const KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.I18N_MODEL || 'gpt-4.1';
const PAR = Number(process.env.I18N_PARALLEL || 6);
const BATCH_CHARS = 7000;
const BATCH_ITEMS = 60;

const SYSTEM = `You translate the user interface and server texts of QEVO — a team task manager / CRM with chats, calls, calendar and an AI assistant (QEVO Bot) — from Russian into natural, concise US English.

You get JSON {"items":[{"id","text","kind","where"}]} and return JSON {"t":{"<id>":"<translation>"}} with EVERY id.
kind: jsx = visible text between tags; attr = tooltip/placeholder/aria label; lit/tpl = string in code (button label, message, email, AI prompt…); sql = a value stored in the database. "where" is the source file — use it as context.

Rules:
- Keep placeholders {0}, {1}… exactly (same set), you may reorder them to fit English.
- Keep HTML tags, Markdown, emoji, URLs, e-mail addresses, code, JSON keys, file names and words with underscores unchanged.
- Keep leading/trailing spaces, line breaks and final punctuation style. Keep it short where it is a button or label.
- Russian guillemets «…» become English double quotes "…". Ё/е plural and gender variants: translate each variant on its own to the natural English form.
- A fragment (string glued with others in code) stays a fragment: do not add words that are not there.
- Texts for the AI (prompts, instructions): translate fully and faithfully. Where they say to answer/write in Russian, say "in English". Keep the output format, JSON field names and enum values with underscores exactly.
- Russian-specific things with no English meaning (Russian grammar cases, 54-FZ receipts) — translate literally, do not invent.
- Never answer with Russian. Brand names stay: QEVO, QEVO Bot, Telegram, Google, YooKassa, Bitrix24, YouGile, Kimi.

Glossary (use consistently): Постановщик → Reporter; Исполнитель → Assignee; Соисполнитель → Co-assignee; Наблюдатель → Watcher; Задача → Task; Проект → Project; Доска → Board; Колонка → Column; Новые → New; В работе → In progress; На тестировании → In review; Готово → Done; Срок → Due date; Просрочено → Overdue; Пространство/Организация (компании) → Workspace; Владелец → Owner; Руководитель → Manager; Сотрудник → Member; Фокус дня → Daily Focus; Входящие → Inbox; Пульс команды → Team Pulse; Инфоцентр → Project Hub; Служба заботы → Care Team; Фоновый помощник → Background Assistant; ИИ-секретарь → AI Secretary; Созвон → Call; Встреча → Meeting; Стикеры → Stickers; Спринт → Sprint; Чек-лист → Checklist; Личный кабинет → My Account; Тариф и оплата → Plan & Billing; Пробный период → Trial; Шаблон → Template; Тег → Tag; Направление → Area.`;

function load(p) { return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; }
const ph = (s) => (s.match(/\{\d+\}/g) || []).sort().join(',');
const CYR = /[А-Яа-яЁё]/;

function check(src, tr) {
  if (typeof tr !== 'string' || !tr.trim()) return 'пусто';
  if (ph(src) !== ph(tr)) return 'плейсхолдеры';
  if (CYR.test(tr)) return 'кириллица';
  return null;
}

/** Деньги на счёте кончились: повторять бесполезно — 24.12 выкладка простояла на повторах 45 минут. */
let broke = false;

async function call(items, attempt = 0) {
  if (broke) throw new Error('счёт OpenAI не пополнен');
  const body = {
    model: MODEL,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: JSON.stringify({ items }) },
    ],
  };
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  });
  if (r.status === 429 || r.status >= 500) {
    if (/insufficient_quota|no credits|billing/i.test(await r.text().catch(() => ''))) {
      if (!broke) console.error('счёт OpenAI не пополнен — новые строки остаются без перевода');
      broke = true;
      throw new Error(`HTTP ${r.status}`);
    }
    if (attempt > 5) throw new Error(`HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
    return call(items, attempt + 1);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  const out = JSON.parse(j.choices[0].message.content);
  return out.t || {};
}

async function main() {
  const [dictPath, ...sources] = process.argv.slice(2);
  if (!KEY) { console.error('нет OPENAI_API_KEY'); process.exit(1); }
  const dict = load(dictPath);
  const src = {};
  for (const p of sources) for (const [k, v] of Object.entries(load(p))) {
    const e = src[k] || (src[k] = { kinds: [], files: [] });
    for (const x of v.kinds) if (!e.kinds.includes(x)) e.kinds.push(x);
    for (const f of v.files) if (!e.files.includes(f) && e.files.length < 3) e.files.push(f);
  }
  const todo = Object.keys(src).filter((k) => typeof dict[k] !== 'string');
  console.log(`строк ${Object.keys(src).length}, перевести ${todo.length}, модель ${MODEL}`);
  if (!todo.length) return;
  // пачки по файлу: соседние строки одного экрана переводятся вместе — согласованнее
  todo.sort((a, b) => (src[a].files[0] || '').localeCompare(src[b].files[0] || '') || a.localeCompare(b));
  const batches = [];
  let cur = [], size = 0;
  for (const k of todo) {
    if (cur.length && (size + k.length > BATCH_CHARS || cur.length >= BATCH_ITEMS)) { batches.push(cur); cur = []; size = 0; }
    cur.push(k); size += k.length;
  }
  if (cur.length) batches.push(cur);
  const failed = {};
  let done = 0, next = 0;
  const save = () => fs.writeFileSync(dictPath, JSON.stringify(dict, Object.keys(dict).sort(), 1));
  async function runBatch(keys) {
    const items = keys.map((k, i) => ({ id: String(i), text: k, kind: src[k].kinds[0], where: src[k].files[0] }));
    let res = {};
    try { res = await call(items); } catch (e) { console.error('пачка:', e.message); }
    const retry = [];
    keys.forEach((k, i) => {
      const bad = check(k, res[String(i)]);
      if (bad) retry.push(k); else dict[k] = res[String(i)];
    });
    // вторая попытка — по одной строке, без соседей
    for (const k of retry) {
      let r2 = {};
      try { r2 = await call([{ id: '0', text: k, kind: src[k].kinds[0], where: src[k].files[0] }]); } catch { /* ниже — в отчёт */ }
      const bad = check(k, r2['0']);
      if (bad) failed[k] = bad; else dict[k] = r2['0'];
    }
    done += keys.length;
  }
  async function worker() {
    while (next < batches.length) {
      const b = batches[next++];
      await runBatch(b);
      save();
      if (next % 10 === 0) console.log(`  ${done}/${todo.length}`);
    }
  }
  await Promise.all(Array.from({ length: PAR }, worker));
  save();
  const nf = Object.keys(failed).length;
  console.log(`готово: переведено ${todo.length - nf}, не удалось ${nf}`);
  if (nf) fs.writeFileSync(dictPath.replace(/\.json$/, '.failed.json'), JSON.stringify(failed, null, 1));
}

main().catch((e) => { console.error(e); process.exit(1); });
