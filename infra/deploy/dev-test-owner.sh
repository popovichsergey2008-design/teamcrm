#!/usr/bin/env bash
# #5127 п. 4: тестовый владелец в dev.qevo.one для внешнего помощника.
#
# Заводит в dev-копии (пространство TENANT, по умолчанию 2) сотрудника с ролью владельца
# через сам dev-API (как это делает экран «Команда»), с случайным паролем. Пароль НЕ печатает:
# отправляет сообщением в Telegram сотруднику боевого пространства TO_USER (через бота QEVO)
# и кладёт копию в /opt/teamcrm/state/dev-test-owner.txt (только для владельца сервера).
#
# Запуск: bash /opt/teamcrm/deploy/dev-test-owner.sh [email] [имя] [TO_USER] [TENANT]
set -euo pipefail
cd /opt/teamcrm

EMAIL="${1:-claude-test@qevo.one}"
NAME="${2:-Claude (тест)}"
TO_USER="${3:-115}"
TENANT="${4:-2}"
say() { echo "[dev-test-owner] $*"; }

PASS="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
RESULT="$(docker compose exec -T -e EMAIL="$EMAIL" -e NAME="$NAME" -e PASS="$PASS" -e TENANT="$TENANT" crm-api-dev node - <<'JS'
const jwt = require('jsonwebtoken');
// владелец id 2 есть в копии пространства; токен подписан секретом dev (у dev он свой)
const token = jwt.sign({ sub: '2', tenantId: process.env.TENANT, role: 'owner', email: 'seed@dev' }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' });
(async () => {
  const r = await fetch('http://127.0.0.1:3000/api/users', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.EMAIL, password: process.env.PASS, fullName: process.env.NAME, role: 'owner' }),
  });
  const text = await r.text();
  console.log(r.status + ' ' + text.slice(0, 300));
})();
JS
)"
case "$RESULT" in
  201*|200*) say "сотрудник заведён: $EMAIL (владелец, пространство $TENANT)" ;;
  *) say "dev-API не завёл сотрудника: $RESULT"; exit 1 ;;
esac
if echo "$RESULT" | grep -q '"usedExistingAccount":true'; then
  say "аккаунт уже существовал — заданный пароль НЕ применён; удалите сотрудника в dev и запустите снова"; exit 1
fi

install -d -m 700 state
umask 077
printf 'dev.qevo.one\nлогин: %s\nпароль: %s\n' "$EMAIL" "$PASS" > state/dev-test-owner.txt

# ── доставка: Telegram боевого бота → сотрудник TO_USER ──
TOKEN="$(grep -E '^TELEGRAM_BOT_TOKEN=' .env | cut -d= -f2- | tr -d "\"'" || true)"
CHAT="$(docker compose exec -T crm-postgres psql -U teamcrm -d teamcrm -tA -c "SELECT telegram_user_id FROM telegram_accounts WHERE user_id = ${TO_USER} ORDER BY linked_at DESC LIMIT 1" | head -1)"
if [ -z "$TOKEN" ] || [ -z "$CHAT" ]; then
  say "Telegram недоступен (нет токена или привязки у сотрудника ${TO_USER}); данные в state/dev-test-owner.txt"; exit 0
fi
TEXT="Тестовая среда QEVO для обучения бота: https://dev.qevo.one
Логин: ${EMAIL}
Пароль: ${PASS}
Роль — владелец пространства «${NAME}». Это копия вашего пространства без других клиентов; почта, Telegram и пуши там выключены. Ключ нейросети задайте сами: Настройки → Интеграции → ИИ. Пароль лучше сменить в профиле."
# из России api.telegram.org отвечает не с первой попытки — повторяем, как делает сам бот
if curl -sS -m 8 --retry 6 --retry-all-errors --retry-delay 1 -o /tmp/tg-out.json \
     -X POST "https://api.telegram.org/bot${TOKEN}/sendMessage" \
     --data-urlencode "chat_id=${CHAT}" --data-urlencode "text=${TEXT}" \
   && grep -q '"ok":true' /tmp/tg-out.json; then
  say "данные входа отправлены в Telegram сотруднику ${TO_USER}"
else
  say "Telegram не принял сообщение; данные в state/dev-test-owner.txt"
fi
rm -f /tmp/tg-out.json
