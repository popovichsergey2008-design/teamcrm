#!/usr/bin/env node
/*
  Перевод системных данных базы для английской версии (my.qevo.app).

  Миграции кладут в базу русские тексты: промпты ИИ (prompt_versions — их берёт PromptOps
  раньше кода), описания ролей, тарифов. Подстановка строк при сборке их не видит.
  Этот шаг берёт из базы ТОЛЬКО системные строки (не данные клиентов), переводит то, чего
  нет в словаре (через i18n-translate.cjs), и пишет перевод обратно. Повторный запуск
  ничего не меняет: русских строк в этих полях уже нет.

  node i18n-db.cjs <dict.json>        (DATABASE_URL, OPENAI_API_KEY в окружении; модуль pg)
*/
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Client } = require('pg');

const CYR = /[А-Яа-яЁё]/;
// только системное: глобальные шаблоны промптов (tenant_id IS NULL) и справочники
const TARGETS = [
  { table: 'roles', column: 'description', where: 'TRUE' },
  { table: 'prompt_templates', column: 'title', where: 'tenant_id IS NULL' },
  { table: 'prompt_templates', column: 'description', where: 'tenant_id IS NULL' },
  { table: 'prompt_versions', column: 'body', where: 'template_id IN (SELECT id FROM prompt_templates WHERE tenant_id IS NULL)' },
  { table: 'prompt_versions', column: 'note', where: 'template_id IN (SELECT id FROM prompt_templates WHERE tenant_id IS NULL)' },
  { table: 'billing_plans', column: 'title', where: 'TRUE', key: 'code' },
  { table: 'billing_plans', column: 'description', where: 'TRUE', key: 'code' },
  { table: 'billing_plan_versions', column: 'title', where: 'TRUE' },
  { table: 'billing_plan_versions', column: 'description', where: 'TRUE' },
];

async function main() {
  const dictPath = path.resolve(process.argv[2]);
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  /*
    #5341 п. 2, #5348 п. 3: за рубежом умолчания — не Москва и не русский. Пояс при регистрации
    берётся из браузера (X-Client-Tz), приглашённые получают пояс компании; это — запасные значения.
    Язык профиля следует языку интерфейса: в английской версии он один — en.
  */
  for (const q of [
    `ALTER TABLE users ALTER COLUMN locale SET DEFAULT 'en'`,
    `ALTER TABLE users ALTER COLUMN timezone SET DEFAULT 'America/New_York'`,
    `ALTER TABLE tenants ALTER COLUMN timezone SET DEFAULT 'America/New_York'`,
    `UPDATE users SET locale = 'en' WHERE locale <> 'en'`,
  ]) await db.query(q).catch((e) => console.error(`умолчания: ${e.message}`));
  const rows = [];
  for (const t of TARGETS) {
    const key = t.key || 'id';
    const r = await db.query(`SELECT ${key}::text AS id, ${t.column} AS v FROM ${t.table} WHERE ${t.where} AND ${t.column} ~ '[А-Яа-яЁё]'`)
      .catch((e) => { console.error(`${t.table}.${t.column}: ${e.message}`); return { rows: [] }; });
    for (const x of r.rows) rows.push({ ...t, id: x.id, v: x.v });
  }
  console.log(`системных строк по-русски: ${rows.length}`);
  if (!rows.length) { await db.end(); return; }
  const src = {};
  for (const r of rows) src[r.v] = { kinds: [r.table === 'prompt_versions' && r.column === 'body' ? 'lit' : 'sql'], files: [`db:${r.table}.${r.column}`] };
  const srcPath = path.join(path.dirname(dictPath), 'src-db.json');
  fs.writeFileSync(srcPath, JSON.stringify(src));
  execFileSync(process.execPath, [path.join(__dirname, 'i18n-translate.cjs'), dictPath, srcPath], { stdio: 'inherit' });
  const dict = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
  let n = 0;
  for (const r of rows) {
    const tr = dict[r.v];
    if (typeof tr !== 'string' || !tr.trim() || CYR.test(tr)) continue;
    try {
      await db.query(`UPDATE ${r.table} SET ${r.column} = $1 WHERE ${r.key || 'id'}::text = $2`, [tr, r.id]);
      n++;
    } catch (e) { console.error(`${r.table}.${r.column} ${r.id}: ${e.message}`); }
  }
  // объявление о переезде русского сервера здесь не к месту
  await db.query(`DELETE FROM system_notices WHERE text ~ '[А-Яа-яЁё]'`).catch(() => undefined);
  console.log(`база: переведено ${n} из ${rows.length}`);
  await db.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
