#!/usr/bin/env node
/*
  Перевод целых файлов (справка бота backend/handbook/*.md, база ответов заботы *.json)
  для английской версии my.qevo.app.

  node i18n-docs.cjs <out-dir> <file-or-dir> [...]

  Каждый файл переводится целиком (длинный — частями по заголовкам) и кладётся в
  <out-dir> под тем же относительным именем. Рядом — <out-dir>/.hashes.json: файл,
  исходник которого не менялся, повторно не переводится и не оплачивается.
  Картинки и прочее без кириллицы не трогаются. Ключ — OPENAI_API_KEY.
*/
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.I18N_MODEL || 'gpt-4.1';
const CHUNK = 9000;
const CYR = /[А-Яа-яЁё]/;

/*
  #5341 п. 5: зарубежная версия (web.qevo.app, серверы в ЕС) — не дословный перевод, а адаптация:
  российских сервисов и реквизитов там нет. Цены и оплату не трогаем — ждут решения владельца.
  Правила поменялись — меняем DOCS_VERSION: справка переведётся заново один раз.
*/
const DOCS_VERSION = 'intl-2';
const ADAPT = ` This is the INTERNATIONAL edition (web.qevo.app, data stored in the EU), so adapt, don't copy Russia-specific things: drop Telegram (the bot, notifications, forwarding) — say "the mobile app or email" where a channel is needed; drop Yandex (Calendar, Disk, Mail), Mail.ru and VK — keep Google and Outlook; Bitrix24 and YouGile imports → "import from Trello, Notion or CSV/Excel"; INN / TIN → "tax ID"; remove 152-FZ, Roskomnadzor, the Russian software registry, Russian holidays and the Labor Code; "Moscow time"/"MSK" → "your time zone"; app.qevo.one → web.qevo.app; Russian personal names in examples → Western ones (Gleb → Alex, Konstantin → Sam, Anna stays Anna, Sergey → Mark). Leave prices, currencies and payment methods exactly as in the source — they are decided by the owner. Never invent features.`;
const SYSTEM_MD = `Translate this Markdown document of QEVO (team task manager / CRM with chats, calls, calendar and the AI assistant QEVO Bot) from Russian into natural US English. Keep Markdown structure, links, image paths, code, URLs and emoji exactly. Russian guillemets «…» become "…". Use: Постановщик → Reporter, Исполнитель → Assignee, Фокус дня → Daily Focus, Входящие → Inbox, Пульс команды → Team Pulse, Инфоцентр → Project Hub, Служба заботы → QEVO Care, Пространство → Workspace, Личный кабинет → Settings & integrations, На тестировании → In review. Answer with the translated document only.` + ADAPT;
const SYSTEM_JSON = `Translate all Russian string VALUES in this JSON (a Q&A knowledge base of QEVO, a team task manager / CRM) into natural US English. Keep keys, structure, ids, URLs and non-Russian values exactly. Answer with valid JSON only.`;

async function ask(system, text, attempt = 0) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, temperature: 0.2, messages: [{ role: 'system', content: system }, { role: 'user', content: text }] }),
  });
  // деньги на счёте кончились — повторять незачем: выходим сразу, остаётся прежний перевод справки
  if (r.status === 429 && /insufficient_quota|no credits/i.test(await r.clone().text())) { console.error('на счёте OpenAI нет денег — справка остаётся прежней'); process.exit(1); }
  if ((r.status === 429 || r.status >= 500) && attempt < 6) {
    await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
    return ask(system, text, attempt + 1);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  return j.choices[0].message.content.replace(/^```(?:markdown|md|json)?\n([\s\S]*?)\n```\s*$/, '$1');
}

/** Части не длиннее CHUNK — по заголовкам, иначе по пустым строкам. */
function chunks(md) {
  const parts = md.split(/(?=^#{1,3} )/m);
  const out = [];
  let cur = '';
  for (const p of parts) {
    if (cur && cur.length + p.length > CHUNK) { out.push(cur); cur = ''; }
    if (p.length > CHUNK) {
      for (const para of p.split(/(?<=\n\n)/)) {
        if (cur && cur.length + para.length > CHUNK) { out.push(cur); cur = ''; }
        cur += para;
      }
    } else cur += p;
  }
  if (cur) out.push(cur);
  return out;
}

function list(p) {
  const st = fs.statSync(p);
  if (!st.isDirectory()) return [p];
  const out = [];
  for (const f of fs.readdirSync(p)) {
    const q = path.join(p, f);
    if (fs.statSync(q).isDirectory()) out.push(...list(q));
    else if (/\.(md|json)$/.test(f)) out.push(q);
  }
  return out;
}

async function main() {
  const [outDir, ...inputs] = process.argv.slice(2);
  if (!KEY) { console.error('нет OPENAI_API_KEY'); process.exit(1); }
  fs.mkdirSync(outDir, { recursive: true });
  const hp = path.join(outDir, '.hashes.json');
  const hashes = fs.existsSync(hp) ? JSON.parse(fs.readFileSync(hp, 'utf8')) : {};
  let done = 0, skipped = 0;
  for (const input of inputs) {
    const base = fs.statSync(input).isDirectory() ? input : path.dirname(input);
    for (const f of list(input)) {
      const rel = path.relative(base, f).replace(/\\/g, '/');
      const src = fs.readFileSync(f, 'utf8');
      const h = crypto.createHash('sha256').update(DOCS_VERSION).update(src).digest('hex');
      const dst = path.join(outDir, rel);
      if (hashes[rel] === h && fs.existsSync(dst)) { skipped++; continue; }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      let out;
      if (!CYR.test(src)) out = src;
      else if (f.endsWith('.json')) {
        out = await ask(SYSTEM_JSON, src);
        JSON.parse(out); // битый JSON — пусть упадёт здесь, а не в бою
      } else {
        const parts = [];
        for (const c of chunks(src)) parts.push(await ask(SYSTEM_MD, c));
        out = parts.join(parts.every((p) => p.endsWith('\n')) ? '' : '\n');
      }
      fs.writeFileSync(dst, out);
      hashes[rel] = h;
      fs.writeFileSync(hp, JSON.stringify(hashes, null, 1));
      done++;
      console.log(`  ${rel}`);
    }
  }
  console.log(`документы: переведено ${done}, без изменений ${skipped}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
