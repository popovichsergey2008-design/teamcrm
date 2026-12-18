#!/usr/bin/env node
/*
  Перевод QEVO при сборке (английская версия my.qevo.app, 07.12.2026).

  Код написан по-русски: строки зашиты прямо в компоненты и сервисы, слоя переводов нет.
  Переписать 900 файлов на t('key') — недели работы и риск для русского прода. Поэтому
  перевод делается при СБОРКЕ английской версии: этот скрипт находит в исходниках каждую
  русскую строку (литерал, шаблон, текст JSX, русские значения внутри SQL) и подставляет
  перевод из словаря i18n/<locale>.json. Русская сборка этот шаг не запускает вовсе.

  Словарь — «русский текст → перевод», один на фронт и сервер: одинаковые строки
  (названия колонок, статусы) переводятся одинаково с обеих сторон.

  Команды:
    extract <src> <out.json>                 — русские строки с местом и видом
    apply   <src> <dict.json> [<locale>]     — подставить перевод в файлы (на месте!)
    missing <source.json> <dict.json>        — сколько строк ещё без перевода

  Что НЕ переводится (остаётся как есть, логика не ломается):
    • аргументы new RegExp(...) и строки, похожие на исходник регулярного выражения;
    • служебные слова с подчёркиванием (вопрос_без_ответа) — это ключи, не текст;
    • сообщения журналов (this.log.*, console.*, logger.*) — их читаем мы;
    • SQL целиком — переводятся только русские значения в кавычках внутри него;
    • строки из файлов, помеченных в начале комментарием «i18n: keep».
  Этот файл лежит в frontend/scripts и backend/scripts одинаковым (контекст сборки Docker
  у пакетов свой); сверку делает CI.
*/
const fs = require('fs');
const path = require('path');

function loadTs(from) {
  try { return require(require.resolve('typescript', { paths: [from, process.cwd(), __dirname] })); }
  catch { return require('typescript'); }
}

const CYR = /[А-Яа-яЁё]/;
const IDENT = /^[А-Яа-яЁё0-9]+(?:_[А-Яа-яЁё0-9]+)+$/;
const REGEXY = /\\[bdswBDSWpu]|\(\?[:=!<]|\[[^\]\s]*[а-яё]-[а-яё][^\]]*\]|\[\^/;
const SQLY = /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|WHERE|VALUES|ON\s+CONFLICT)\b/;
const LOG_CALLEE = /^(console|this\.log|this\.logger|logger|log|Logger)\.(log|warn|error|debug|info|verbose|trace)$/;

/** Данные в JSON (база ответов заботы и т. п.): переводятся значения, ключи — нет. */
function walkJson(root) {
  const out = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) { if (!/^(node_modules|dist|coverage)$/.test(f)) walk(p); }
      else if (/\.data\.json$/.test(f)) out.push(p);
    }
  })(root);
  return out.sort();
}

/** Обход значений JSON: fn(строка) → замена или undefined. */
function mapJson(v, fn) {
  if (typeof v === 'string') { const r = fn(v); return r === undefined ? v : r; }
  if (Array.isArray(v)) return v.map((x) => mapJson(x, fn));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapJson(x, fn)]));
  return v;
}

function walkFiles(root) {
  const out = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) { if (!/^(node_modules|dist|coverage|__tests__)$/.test(f)) walk(p); }
      else if (/\.(tsx?|mts|cts)$/.test(f) && !/\.(spec|test)\.[cm]?tsx?$|\.d\.ts$/.test(f)) out.push(p);
    }
  })(root);
  return out.sort();
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

function calleeText(ts, call, src) {
  return call.expression ? call.expression.getText(src) : '';
}

/** Не трогаем: аргумент RegExp, журнал, тегированный шаблон. */
function excluded(ts, node, src) {
  // имя свойства ({ 'Новые': … }) — ключ поиска, а не текст: разные русские ключи
  // перевелись бы в одно английское слово и столкнулись
  const par = node.parent;
  if (par && par.name === node && (ts.isPropertyAssignment(par) || ts.isPropertySignature(par)
    || ts.isEnumMember(par) || ts.isPropertyDeclaration(par) || ts.isMethodDeclaration(par))) return true;
  let p = node.parent;
  for (let depth = 0; p && depth < 4; depth++, p = p.parent) {
    if ((ts.isNewExpression(p) || ts.isCallExpression(p)) && p.expression) {
      const c = calleeText(ts, p, src);
      if (/(^|\.)RegExp$/.test(c)) return true;
      if (LOG_CALLEE.test(c)) return true;
      break;
    }
    if (ts.isTaggedTemplateExpression(p)) return true;
    if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return true;
  }
  return false;
}

/** Русские значения в кавычках внутри SQL: 'На тестировании' → отдельные ключи. */
function sqlFragments(text) {
  const out = [];
  const re = /'((?:[^']|'')*)'/g;
  let m;
  while ((m = re.exec(text))) {
    const v = m[1].replace(/''/g, "'");
    if (CYR.test(v) && !IDENT.test(v)) out.push({ start: m.index + 1, end: m.index + 1 + m[1].length, text: v });
  }
  return out;
}

/** Все переводимые места файла: { kind, key, start, end, ...для шаблона — части }. */
function units(ts, file, code) {
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  if (/^\s*(\/\/|\/\*)\s*i18n:\s*keep/.test(code)) return { src, list: [] };
  const list = [];
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const t = node.text;
      if (CYR.test(t) && !IDENT.test(t) && !excluded(ts, node, src)) {
        const start = node.getStart(src), end = node.getEnd();
        if (SQLY.test(t)) {
          // в исходнике фрагменты ищем по сырому тексту литерала (без кавычек-ограничителей)
          const raw = code.slice(start + 1, end - 1);
          for (const f of sqlFragments(raw)) list.push({ kind: 'sql', key: f.text, start: start + 1 + f.start, end: start + 1 + f.end, file });
        } else if (!REGEXY.test(t)) {
          const inAttr = ts.isJsxAttribute(node.parent);
          list.push({ kind: inAttr ? 'attr' : (ts.isNoSubstitutionTemplateLiteral(node) ? 'tpl0' : 'lit'), key: t, start, end, file });
        }
      }
    } else if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
      const key = parts.map((p, i) => (i ? `{${i - 1}}` : '') + p).join('');
      if (CYR.test(key) && !excluded(ts, node, src)) {
        const start = node.getStart(src), end = node.getEnd();
        if (SQLY.test(key)) {
          // SQL-шаблон: только русские значения в кавычках внутри каждой части
          const pieces = [node.head, ...node.templateSpans.map((s) => s.literal)];
          for (const piece of pieces) {
            const ps = piece.getStart(src), pe = piece.getEnd();
            const raw = code.slice(ps, pe);
            for (const f of sqlFragments(raw)) list.push({ kind: 'sql', key: f.text, start: ps + f.start, end: ps + f.end, file });
          }
        } else if (!REGEXY.test(key)) {
          list.push({ kind: 'tpl', key, start, end, file, exprs: node.templateSpans.map((s) => [s.expression.getStart(src), s.expression.getEnd()]) });
        }
      }
    } else if (ts.isJsxText(node)) {
      const raw = node.getFullText(src);
      const key = norm(raw);
      if (CYR.test(key)) {
        const lead = raw.match(/^\s*/)[0], trail = raw.match(/\s*$/)[0];
        list.push({ kind: 'jsx', key, start: node.getFullStart() + lead.length, end: node.getEnd() - trail.length, file });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return { src, list };
}

// ── extract ──
function extract(root, out) {
  const ts = loadTs(root);
  const res = {};
  for (const f of walkFiles(root)) {
    const { list } = units(ts, f, fs.readFileSync(f, 'utf8'));
    const rel = path.relative(root, f).replace(/\\/g, '/');
    for (const u of list) {
      const e = res[u.key] || (res[u.key] = { kinds: [], files: [] });
      if (!e.kinds.includes(u.kind)) e.kinds.push(u.kind);
      if (!e.files.includes(rel) && e.files.length < 5) e.files.push(rel);
    }
  }
  for (const f of walkJson(root)) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    mapJson(JSON.parse(fs.readFileSync(f, 'utf8')), (t) => {
      if (!CYR.test(t) || IDENT.test(t)) return undefined;
      const e = res[t] || (res[t] = { kinds: [], files: [] });
      if (!e.kinds.includes('data')) e.kinds.push('data');
      if (!e.files.includes(rel) && e.files.length < 5) e.files.push(rel);
      return undefined;
    });
  }
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  console.log(`extract: ${Object.keys(res).length} строк → ${out}`);
}

// ── apply ──
const placeholders = (s) => (s.match(/\{\d+\}/g) || []).sort().join(',');

function escTpl(s) { return s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${'); }

let UI_BUILD = false;
function applyFile(ts, file, dict, locale, stats) {
  const code = fs.readFileSync(file, 'utf8');
  const { list } = units(ts, file, code);
  const localeTag = locale === 'en' ? 'en-US' : locale;
  // правки по порядку; вложенные (строка внутри ${...} шаблона) рисуются внутри внешней
  const edits = [];
  for (const u of list) {
    const tr = dict[u.key];
    if (typeof tr !== 'string' || !tr.trim()) { stats.miss++; continue; }
    if (u.kind === 'tpl' && placeholders(tr) !== placeholders(u.key)) { stats.bad++; continue; }
    // #5341 п. 4: в английских текстах адрес приложения — web.qevo.app (проверки домена в коде не трогаем)
    edits.push({ ...u, tr: locale === 'en' ? enText(tr) : tr });
    stats.hit++;
  }
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  /** Код [s, e) с применёнными правками, которые целиком внутри. */
  const render = (s, e, from) => {
    let out = '';
    let pos = s;
    for (let i = from; i < edits.length; i++) {
      const ed = edits[i];
      if (ed.start >= e) break;
      if (ed.start < pos) continue; // вложенная — её уже нарисовал родитель
      out += code.slice(pos, ed.start) + draw(ed, i);
      pos = ed.end;
    }
    return out + code.slice(pos, e);
  };
  const draw = (ed, i) => {
    const tr = ed.tr;
    if (ed.kind === 'sql') return tr.replace(/'/g, "''");
    if (ed.kind === 'jsx') return /[{}<>]/.test(tr) ? `{${JSON.stringify(tr)}}` : tr;
    if (ed.kind === 'attr') return `{${JSON.stringify(tr)}}`;
    if (ed.kind === 'tpl') {
      return '`' + escTpl(tr).replace(/\{(\d+)\}/g, (_, k) => {
        const [es, ee] = ed.exprs[Number(k)];
        return '${' + render(es, ee, i + 1) + '}';
      }) + '`';
    }
    return JSON.stringify(tr);
  };
  let out = render(0, code.length, 0);
  // короткий код языка там, где он задаёт язык работы: распознавание речи (Whisper),
  // язык человека по умолчанию, кнопка Google, поиск эмодзи, <html lang> писем
  const lang = locale;
  out = out
    .replace(/(append\(\s*['"]language['"]\s*,\s*)(['"])ru\2/g, `$1$2${lang}$2`)
    .replace(/(\blocale:\s*)(['"])ru\2/g, `$1$2${lang}$2`)
    .replace(/(setLocale\(\s*)(['"])ru\2/g, `$1$2${lang}$2`)
    .replace(/(<html lang=)(["']?)ru\2/g, `$1$2${lang}$2`)
    .replace(/(\blang\s*\?\?\s*)(['"])ru\2/g, `$1$2${lang}$2`)
    .replace(/(\.lang\?*\.toLowerCase\(\)\.startsWith\(\s*)(['"])ru\2/g, `$1$2${lang}$2`);
  /*
    #5259 п. 3: за рубежом даты «Dec 14» (не «12/14» и не «14.12») и время 12 часов «2:30 PM».
    Только в форматах, которые были русскими (подписи для людей): en-US с месяцем цифрами
    и 24 часами служит в коде для разбора даты на части — его трогать нельзя.
  */
  // только интерфейс (рядом с файлом есть vite.config.*): сервер разбирает ru-RU-форматы на части
  if (locale === 'en' && UI_BUILD) {
    out = out.replace(/((?:toLocale(?:Date|Time)?String|Intl\.DateTimeFormat)\(\s*[^,()]*?,?\s*(['"])ru-RU\2\s*,\s*\{)([^{}]*)\}/g, (m, head, _q, body) => `${head}${body
      .replace(/(\bmonth:\s*)(['"])2-digit\2/g, '$1$2short$2')
      .replace(/(\bhourCycle:\s*)(['"])h23\2/g, '$1$2h12$2')
      .replace(/(\bhour12:\s*)false\b/g, '$1true')
      .replace(/(\bhour:\s*)(['"])2-digit\2/g, '$1$2numeric$2')}}`);
  }
  /*
    #5341 п. 2, #5348 п. 2: запасной пояс «Europe/Moscow» (когда у человека и компании пояс не
    задан, в SQL-срезах по дням, в подписях времени) за рубежом — America/New_York. Только как
    значение: ключи таблиц поясов ('Europe/Moscow': 'Мск') не трогаем.
  */
  if (locale === 'en') {
    out = out.replace(/((?:\|\||\?\?|=>|\breturn|\btimeZone:|\btz:|AT TIME ZONE|[?:,=(])\s*)(['"])Europe\/Moscow\2(?!\s*:)/g, '$1$2America/New_York$2');
    out = enTypography(out);
  }
  out = out.replace(/(['"`])ru-RU\1/g, `$1${localeTag}$1`)
    .replace(/(toLocale(?:Date|Time)?String\(\s*|new Intl\.[A-Za-z]+\(\s*|Intl\.[A-Za-z]+\(\s*)(['"])ru\2/g, `$1$2${localeTag}$2`);
  if (out !== code) { fs.writeFileSync(file, out); stats.files++; }
}

/**
 * #5340, #5341 п. 4, #5343 п. 2: английская типографика — кавычки “ ”, а не « », и номер «#5»,
 * а не «№5». Во всём тексте сборки EN: подписи, ответы бота, шаблоны (и в регулярках — их
 * входной текст в EN такой же).
 */
function enTypography(t) {
  return t.replace(/«/g, '“').replace(/»/g, '”').replace(/№\s?/g, '#');
}

/** Переведённый текст для зарубежа: адрес приложения — web.qevo.app (и ссылка «скачать» — web.qevo.app/get). */
function enText(t) {
  return t.replace(/\bapp\.qevo\.one\b/g, 'web.qevo.app');
}

function apply(root, dictPath, locale = 'en') {
  const ts = loadTs(root);
  UI_BUILD = ['vite.config.ts', 'vite.config.js', 'vite.config.mts'].some((f) => fs.existsSync(path.join(root, f)) || fs.existsSync(path.join(root, '..', f)));
  const dict = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
  const stats = { files: 0, hit: 0, miss: 0, bad: 0 };
  for (const f of walkFiles(root)) applyFile(ts, f, dict, locale, stats);
  for (const f of walkJson(root)) {
    const data = mapJson(JSON.parse(fs.readFileSync(f, 'utf8')), (t) => {
      if (!CYR.test(t)) return undefined;
      const tr = dict[t];
      if (typeof tr === 'string' && tr.trim()) { stats.hit++; return locale === 'en' ? enTypography(enText(tr)) : tr; }
      stats.miss++;
      return undefined;
    });
    fs.writeFileSync(f, JSON.stringify(data, null, 1));
    stats.files++;
  }
  console.log(`apply ${locale}: файлов ${stats.files}, подставлено ${stats.hit}, без перевода ${stats.miss}, отброшено ${stats.bad}`);
}

function missing(sourcePath, dictPath) {
  const src = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  const dict = fs.existsSync(dictPath) ? JSON.parse(fs.readFileSync(dictPath, 'utf8')) : {};
  const miss = Object.keys(src).filter((k) => typeof dict[k] !== 'string');
  console.log(`строк ${Object.keys(src).length}, без перевода ${miss.length}`);
  return miss;
}

module.exports = { units, walkFiles, loadTs, extract, apply, missing, enTypography };

if (require.main === module) {
  const [cmd, a, b, c] = process.argv.slice(2);
  if (cmd === 'extract') extract(path.resolve(a), path.resolve(b));
  else if (cmd === 'apply') apply(path.resolve(a), path.resolve(b), c || 'en');
  else if (cmd === 'missing') missing(path.resolve(a), path.resolve(b));
  else { console.error('usage: i18n.cjs extract|apply|missing …'); process.exit(2); }
}
