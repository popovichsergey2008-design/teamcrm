#!/usr/bin/env bash
# Выкладка английской версии (web.qevo.app) на 109.199.99.13: /opt/qevo-en.
# Стенд — без сине-зелёной схемы: собрать образы, пересоздать API и веб, дождаться здоровья.
# Миграции API накатывает сам при старте.
#
# CI зовёт по частям: `release.sh translate` — перевести новые строки (словарь живёт здесь), затем
# образы собирает GitHub и присылает готовыми, затем `release.sh up`. Через этот сервер идут каналы
# app.qevo.one к ИИ и Telegram, и 27.12 он завис во время сборки — тяжёлого здесь больше не делаем.
# Без параметра — всё сразу, со сборкой здесь (запасной путь, если GitHub недоступен).
set -euo pipefail
PHASE=${1:-all}
case $PHASE in all|translate|up) ;; *) echo "release.sh [translate|up]"; exit 2 ;; esac
cd /opt/qevo-en
say() { echo "[release-en] $*"; }

[ -f .env ] || { say "нет /opt/qevo-en/.env — стенд не подготовлен"; exit 1; }
mkdir -p backups
# compose ищет файл рядом с каталогом проекта
cp -f en/docker-compose.yml docker-compose.yml

# ── Перевод (scripts/i18n*.cjs). Словарь живёт на сервере (i18n/en.json) и только
#    дополняется: переводятся лишь строки, которых в нём нет, — новые правки кода доезжают
#    до web.qevo.app уже английскими. Первый словарь — из репозитория (en/i18n/en.json).
#    Исправить уже переведённое — парой в en/i18n/overrides.json: она главнее словаря сервера (#5495).
#    Справка бота (backend/handbook) переводится целиком, неизменённые файлы — из кэша.
I18N=/opt/qevo-en/i18n
mkdir -p "$I18N/tools"
[ -f "$I18N/en.json" ] || cp en/i18n/en.json "$I18N/en.json"
cp -f frontend/scripts/i18n.cjs frontend/scripts/i18n-translate.cjs frontend/scripts/i18n-docs.cjs frontend/scripts/i18n-db.cjs "$I18N/"
if [ ! -d "$I18N/tools/node_modules/typescript" ] || [ ! -d "$I18N/tools/node_modules/pg" ]; then
  say "ставим typescript и pg для перевода"
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$I18N/tools:/t" -w /t node:20-bookworm-slim npm i --no-audit --no-fund --silent typescript@5.6 pg@8 >/dev/null
fi
KEYF=$(mktemp); chmod 600 "$KEYF"; trap 'rm -f "$KEYF"' EXIT; grep -E '^OPENAI_API_KEY=' .env > "$KEYF" || true
envv() { grep -m1 "^$1=" .env | cut -d= -f2-; }
if [ "$PHASE" != up ]; then
say "перевод новых строк"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --env-file "$KEYF" -e NODE_PATH=/tools/node_modules -v /opt/qevo-en:/w -v "$I18N/tools:/tools" -w /w node:20-bookworm-slim sh -c '
  node -e "const f=require(\"fs\");const d=JSON.parse(f.readFileSync(\"i18n/en.json\",\"utf8\"));Object.assign(d,JSON.parse(f.readFileSync(\"en/i18n/overrides.json\",\"utf8\")));f.writeFileSync(\"i18n/en.json\",JSON.stringify(d,null,1))" &&
  node i18n/i18n.cjs extract frontend/src i18n/src-front.json &&
  node i18n/i18n.cjs extract backend/src i18n/src-back.json &&
  node i18n/i18n-translate.cjs i18n/en.json i18n/src-front.json i18n/src-back.json &&
  node i18n/i18n-docs.cjs i18n/handbook backend/handbook' || say "перевод с ошибкой — собираем с тем, что есть"
cp -f "$I18N/en.json" frontend/scripts/i18n-en.json
cp -f "$I18N/en.json" backend/scripts/i18n-en.json
cp -f frontend/scripts/i18n.cjs backend/scripts/i18n.cjs   # один инструмент на оба пакета
cp -f "$I18N"/handbook/*.md backend/handbook/ 2>/dev/null || true
# #5341 п. 4: английские кавычки и «#» вместо «№» и в справке бота
sed -i 's/«/“/g; s/»/”/g; s/№ \?/#/g; s/app\.qevo\.one/web.qevo.app/g' backend/handbook/*.md 2>/dev/null || true

fi
[ "$PHASE" = translate ] && { say "перевод готов"; exit 0; }

if [ "$PHASE" = all ]; then
say "сборка образов"
# по очереди: две сборки TypeScript разом рядом с базой и живым API — 27.12 сервер перестал
# отвечать прямо во время такой сборки, и сайт лёг вместе с выкладкой
nice -n 10 docker compose build --pull en-api
nice -n 10 docker compose build --pull en-web
fi
say "запуск"
# порты звонков 40000–40040 лежат в диапазоне исходящих соединений системы: один из них может быть
# занят на секунду, и API не стартует, а его контейнер остаётся без сети (23.12). Пробуем заново
docker compose up -d --remove-orphans || {
  up=0
  for i in 1 2 3 4 5; do
    say "запуск не удался — пробуем ещё раз ($i)"; sleep 5
    if docker compose up -d --no-deps --force-recreate en-api && docker compose up -d --remove-orphans; then up=1; break; fi
  done
  [ "$up" = 1 ] || { say "API не запустился"; exit 1; }
}

say "ждём здоровья API"
for i in $(seq 1 60); do
  st=$(docker inspect -f '{{.State.Health.Status}}' qevo-en-en-api-1 2>/dev/null || echo none)
  [ "$st" = healthy ] && break
  sleep 5
done
[ "$st" = healthy ] || { say "API не поднялся ($st)"; docker compose logs --tail 80 en-api; exit 1; }
# системные тексты базы (промпты из миграций, роли, тарифы) — после миграций, то есть после старта API
say "перевод системных данных базы"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --env-file "$KEYF" --network qevo-en_en-net   -e DATABASE_URL="postgres://$(envv POSTGRES_USER):$(envv POSTGRES_PASSWORD)@en-postgres:5432/$(envv POSTGRES_DB)"   -e NODE_PATH=/tools/node_modules -v "$I18N:/w" -v "$I18N/tools:/tools" -w /w node:20-bookworm-slim   node i18n-db.cjs en.json || say "база: перевод с ошибкой"
rm -f "$KEYF"
# rsync кладёт nginx.conf новым файлом, а смонтированный файл в контейнере остаётся старым —
# reload его не видит (13.12: my.qevo.app не уводил на web). Пересоздаём edge.
docker compose up -d --force-recreate --no-deps en-edge
# edge только что пересоздан — даём ему подняться (13.12: проверка через секунду дала 000 при живом сайте)
code=000
for i in $(seq 1 12); do
  code=$(curl -sk -o /dev/null -w '%{http_code}' --resolve web.qevo.app:8446:127.0.0.1 https://web.qevo.app:8446/api/health || true)
  [ "$code" = 200 ] && break
  sleep 5
done
say "проверка https://web.qevo.app/api/health → $code"
[ "$code" = 200 ] || exit 1
docker image prune -f >/dev/null 2>&1 || true
say "готово"
