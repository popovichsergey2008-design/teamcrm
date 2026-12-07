#!/usr/bin/env bash
# Выкладка английской версии (my.qevo.app) на 109.199.99.13: /opt/qevo-en.
# Стенд — без сине-зелёной схемы: собрать образы, пересоздать API и веб, дождаться здоровья.
# Миграции API накатывает сам при старте. Запуск: bash /opt/qevo-en/en/release.sh
set -euo pipefail
cd /opt/qevo-en
say() { echo "[release-en] $*"; }

[ -f .env ] || { say "нет /opt/qevo-en/.env — стенд не подготовлен"; exit 1; }
mkdir -p backups
# compose ищет файл рядом с каталогом проекта
cp -f en/docker-compose.yml docker-compose.yml

say "сборка образов"
docker compose build --pull en-api en-web
say "запуск"
docker compose up -d --remove-orphans

say "ждём здоровья API"
for i in $(seq 1 60); do
  st=$(docker inspect -f '{{.State.Health.Status}}' qevo-en-en-api-1 2>/dev/null || echo none)
  [ "$st" = healthy ] && break
  sleep 5
done
[ "$st" = healthy ] || { say "API не поднялся ($st)"; docker compose logs --tail 80 en-api; exit 1; }
docker compose up -d en-edge
docker exec qevo-en-en-edge-1 nginx -s reload >/dev/null 2>&1 || true
code=$(curl -sk -o /dev/null -w '%{http_code}' --resolve my.qevo.app:8446:127.0.0.1 https://my.qevo.app:8446/api/health || true)
say "проверка https://my.qevo.app/api/health → $code"
[ "$code" = 200 ] || exit 1
docker image prune -f >/dev/null 2>&1 || true
say "готово"
