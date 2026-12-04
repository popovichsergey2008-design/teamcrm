#!/usr/bin/env bash
# #5127: тестовая среда dev.qevo.one с копией данных ОДНОГО пространства.
#
# Зачем: внешнему помощнику (Claude у руководителя) нужна «копия данных без реальных
# клиентов», чтобы обучать QEVO-бота и проверять правки кода. Здесь копируется только
# своё пространство (по умолчанию QEVO TEAM, id 2) и демо (120); остальные клиенты,
# пароли, секреты интеграций, привязки Telegram/Google, сессии — вычищаются.
#
# Что делает:  снимок боевой базы (только чтение) → пересоздаёт схему teamcrm_dev →
#              восстанавливает → оставляет только KEEP → чистит секреты и пароли →
#              копирует файлы этих пространств в корзину teamcrm-dev → поднимает dev-API.
# Запуск:      bash /opt/teamcrm/deploy/dev-seed-from-prod.sh [2,120]
# Боевое не трогает. Повторный запуск — свежая копия (всё, что было в dev, пропадает).
# Входы в dev-копию: пароли сброшены всем — тестовый владелец заводится отдельно
# (deploy/dev-test-owner.sh).
set -euo pipefail
cd /opt/teamcrm

KEEP="${1:-2,120}"
[[ "$KEEP" =~ ^[0-9]+(,[0-9]+)*$ ]] || { echo "KEEP: список id через запятую"; exit 1; }
say() { echo "[dev-seed $(date +%H:%M:%S)] $*"; }
PG="docker compose exec -T crm-postgres"
DUMP=/tmp/teamcrm-prod.dump
# замок для deploy/dev-env.sh: выкладка в это время dev-API не поднимает (иначе deadlock на чистке)
install -d -m 700 state
touch state/dev-seed.lock
trap 'rm -f state/dev-seed.lock' EXIT

say "снимок боевой базы (pg_dump, только чтение)"
$PG pg_dump -U teamcrm -Fc --no-owner --no-acl -f "$DUMP" teamcrm

say "останавливаем dev-API и пересоздаём схему teamcrm_dev"
docker compose stop crm-api-dev >/dev/null 2>&1 || true
$PG psql -U teamcrm -d teamcrm_dev -v ON_ERROR_STOP=1 -q <<'SQL'
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION teamcrm_dev;
GRANT ALL ON SCHEMA public TO teamcrm_dev;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SQL

say "восстанавливаем копию (объекты — владельцу teamcrm_dev, чтобы миграции dev-API могли их менять)"
# «расширение уже существует» и COMMENT ON EXTENSION — ожидаемые предупреждения, не ошибки
$PG pg_restore -U teamcrm -d teamcrm_dev --no-owner --no-acl --role=teamcrm_dev -j 3 "$DUMP" >/tmp/dev-seed-restore.log 2>&1 \
  || say "pg_restore завершился с предупреждениями: /tmp/dev-seed-restore.log"
$PG rm -f "$DUMP"

say "оставляем только пространства $KEEP, чистим чужое, секреты, привязки и пароли"
# dev-API ещё раз останавливаем прямо перед чисткой и повторяем её при deadlock:
# 04.12 выкладка подняла dev-API посреди чистки, его индексатор взял замки на knowledge_chunks
prune() {
docker compose stop crm-api-dev >/dev/null 2>&1 || true
$PG psql -U teamcrm -d teamcrm_dev -v ON_ERROR_STOP=1 -q <<SQL
SET session_replication_role = replica;  -- внешние ключи не мешают: сироты вычищаются ниже

-- 1. всё, что помечено пространством, кроме KEEP
DO \$\$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.table_name
             FROM information_schema.columns c
             JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.table_name <> 'tenants'
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE tenant_id IS NOT NULL AND tenant_id NOT IN (${KEEP})', r.table_name);
  END LOOP;
END \$\$;
DELETE FROM tenants WHERE id NOT IN (${KEEP});
UPDATE tenants SET is_test = true, maintenance_enabled = false;
DELETE FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.account_id = a.id);

-- 2. служебные журналы, консоли платформы, секреты, привязки, сессии — целиком
DO \$\$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'app_errors','app_downloads','app_install_days','app_install_events','billing_webhook_events',
    'pc_accounts','pc_sessions','pc_audit','platform_secrets','project_secrets',
    'refresh_tokens','email_verifications','account_recovery_codes','guest_sessions','client_chat_sessions',
    'google_accounts','google_oauth_states','google_calendar_settings','calendar_caldav_accounts','calendar_caldav_events',
    'telegram_accounts','telegram_link_codes','telegram_login_codes','client_telegram_links','client_telegram_codes',
    'telegram_bot_demos','telegram_bot_state','telegram_bot_users',
    'support_actions','support_assignments','support_availability','support_call_requests','support_context',
    'support_internal_notes','support_issue_links','support_participants','support_engineer_grants','support_huddles','support_routing_events',
    'secretary_sent','calendar_reminder_log','demo_shares','onboarding_ai_demo_drafts','chat_extracted_action_messages',
    'push_subscriptions','web_push_subscriptions','signup_attribution','site_events'
  ] LOOP
    -- DELETE, не TRUNCATE: на таблицы ссылаются внешние ключи, а проверки выключены режимом replica
    IF to_regclass('public.' || t) IS NOT NULL THEN EXECUTE format('DELETE FROM public.%I', t); END IF;
  END LOOP;
END \$\$;

-- 2б. ключи ИИ пространства и поиска в интернете — в dev только свои (п. 5 ТЗ)
DO \$\$ BEGIN
  IF to_regclass('public.ai_settings') IS NOT NULL THEN UPDATE ai_settings SET openai_key_enc = NULL, anthropic_key_enc = NULL, openrouter_key_enc = NULL, kimi_key_enc = NULL; END IF;
  IF to_regclass('public.ai_agent_settings') IS NOT NULL THEN UPDATE ai_agent_settings SET web_search_key = NULL; END IF;
END \$\$;

-- 3. пароли и второй фактор — никому: в dev входят только тестовым владельцем
UPDATE accounts SET password_hash = '!dev-no-login', totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL;
UPDATE users SET password_hash = '!dev-no-login' WHERE password_hash IS NOT NULL;

-- 4. сироты по внешним ключам (два прохода: дети детей)
DO \$\$
DECLARE f record; i int;
BEGIN
  FOR i IN 1..2 LOOP
    FOR f IN SELECT c.conrelid::regclass AS child, a.attname AS col, c.confrelid::regclass AS parent, pa.attname AS pcol
               FROM pg_constraint c
               JOIN pg_attribute a  ON a.attrelid  = c.conrelid  AND a.attnum  = c.conkey[1]
               JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
              WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1 AND c.connamespace = 'public'::regnamespace
    LOOP
      EXECUTE format('DELETE FROM %s c WHERE c.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %s p WHERE p.%I = c.%I)', f.child, f.col, f.parent, f.pcol, f.col);
    END LOOP;
  END LOOP;
END \$\$;
SET session_replication_role = DEFAULT;
ANALYZE;
SQL
}
ok=0
for try in 1 2 3; do
  if prune; then ok=1; break; fi
  say "чистка не прошла (попытка $try) — повторяем через 10 с"; sleep 10
done
[ "$ok" = 1 ] || { say "чистка не удалась трижды — dev-API оставлен остановленным, база НЕ готова"; exit 1; }

say "файлы пространств $KEEP → корзина teamcrm-dev"
docker compose exec -T -e KEEP="$KEEP" crm-minio sh -s <<'SH'
set -e
mc alias set l http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
mc mb --ignore-existing l/teamcrm-dev >/dev/null
for t in $(echo "$KEEP" | tr ',' ' '); do
  mc mirror --overwrite --quiet "l/teamcrm/$t/" "l/teamcrm-dev/$t/" || true
done
SH

say "поднимаем dev-API (миграции применятся при старте)"
docker compose up -d crm-api-dev >/dev/null
# в образе API нет wget/curl — смотрим healthcheck самого контейнера
for i in $(seq 1 60); do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' teamcrm-crm-api-dev-1 2>/dev/null)" = healthy ]; then say "dev-API здоров"; break; fi
  sleep 3
  [ "$i" = 60 ] && say "dev-API не поднялся: docker compose logs crm-api-dev"
done

$PG psql -U teamcrm -d teamcrm_dev -tA -c "SELECT 'пространств: ' || count(*) FROM tenants" \
  -c "SELECT 'сотрудников: ' || count(*) FROM users" -c "SELECT 'задач: ' || count(*) FROM tasks" \
  -c "SELECT 'сообщений: ' || count(*) FROM chat_messages" -c "SELECT 'файлов: ' || count(*) FROM files" | sed 's/^/[dev-seed] /'
say "готово: dev.qevo.one — копия пространств $KEEP"
