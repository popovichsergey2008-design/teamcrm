#!/usr/bin/env bash
# #5127 п. 7: логи dev-API только для чтения — отдельный пользователь SSH.
#
# Внешнему помощнику (Claude у руководителя) нужно видеть, что бот делает на тестовом
# сервере, но не нужен доступ к серверу. Пользователь botlogs входит только по ключу,
# и что бы он ни попросил, SSH выполняет одну команду: хвост логов контейнера dev-API.
# Без терминала, без проброса портов, без docker-группы: только sudo на `docker logs`.
#
# Запуск (на сервере, с правами sudo):  sudo bash /opt/teamcrm/deploy/dev-logs-user.sh "ssh-ed25519 AAAA… подпись"
# Отозвать: sudo userdel -r botlogs; sudo rm -f /etc/sudoers.d/botlogs
set -euo pipefail
KEY="${1:?публичный ключ SSH одной строкой}"
[[ "$KEY" =~ ^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256)\ [A-Za-z0-9+/=]+ ]] || { echo "это не похоже на публичный ключ SSH"; exit 1; }
U=botlogs
CONTAINER=teamcrm-crm-api-dev-1

id -u "$U" >/dev/null 2>&1 || useradd -m -s /bin/bash "$U"

cat > /usr/local/bin/dev-logs <<EOF
#!/usr/bin/env bash
# принудительная команда для $U: любая просьба → хвост логов dev-API
case "\${SSH_ORIGINAL_COMMAND:-}" in
  ""|*tail*|*logs*|*api*) exec sudo -n /usr/bin/docker logs --tail 500 -f $CONTAINER ;;
  *since*) exec sudo -n /usr/bin/docker logs --since 2h $CONTAINER ;;
  *) echo "доступны только логи dev-API: ssh $U@<сервер>   (или: ssh $U@<сервер> since — за 2 часа без слежения)"; exit 1 ;;
esac
EOF
chmod 755 /usr/local/bin/dev-logs

printf '%s ALL=(root) NOPASSWD: /usr/bin/docker logs --tail 500 -f %s, /usr/bin/docker logs --since 2h %s\n' "$U" "$CONTAINER" "$CONTAINER" > /etc/sudoers.d/"$U"
chmod 440 /etc/sudoers.d/"$U"
visudo -cf /etc/sudoers.d/"$U" >/dev/null

install -d -m 700 -o "$U" -g "$U" /home/"$U"/.ssh
printf 'command="/usr/local/bin/dev-logs",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty %s\n' "$KEY" > /home/"$U"/.ssh/authorized_keys
chown "$U":"$U" /home/"$U"/.ssh/authorized_keys
chmod 600 /home/"$U"/.ssh/authorized_keys
echo "[dev-logs-user] готово: ssh $U@<сервер> — хвост логов $CONTAINER (только чтение)"
