import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import { AppException } from '../../common/http/app-exception';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';
import { AccountsRepository } from '../auth/accounts.repository';
import { SessionsService } from '../auth/sessions.service';
import { PushService } from '../notifications/push.service';
import { afterLeave } from '../users/leave-hooks';

/** Сколько можно передумать: вошёл за это время — удаление отменилось. */
export const GRACE_DAYS = 14;
const TICK_MS = 60 * 60_000;

interface Space { tenant_id: string; name: string; user_id: string; is_owner: boolean; owners: number; people: number }

/**
 * #5663 п. 6: удаление своего аккаунта. Магазины приложений требуют, чтобы человек мог сделать
 * это сам — в приложении и по ссылке на сайте.
 *
 * Аккаунт (почта и пароль) стираем целиком, личное в пространствах — тоже. Задачи и переписка
 * принадлежат компании и остаются, но без имени: «Удалённый сотрудник».
 */
@Injectable()
export class AccountDeletionService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AccountDeletion');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly db: DbService,
    private readonly accounts: AccountsRepository,
    private readonly sessions: SessionsService,
    private readonly push: PushService,
  ) {}

  onModuleInit(): void {
    if (!runsBackground()) return;
    this.timer = setInterval(() => void this.sweep(), TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  private spaces(accountId: string): Promise<Space[]> {
    return this.db.many<Space>(
      `SELECT u.tenant_id::text, t.name, u.id::text AS user_id, r.code = 'owner' AS is_owner,
              (SELECT count(*)::int FROM users o JOIN roles ro ON ro.id = o.role_id
                WHERE o.tenant_id = u.tenant_id AND ro.code = 'owner' AND o.is_active AND NOT o.is_service) AS owners,
              (SELECT count(*)::int FROM users p WHERE p.tenant_id = u.tenant_id AND p.is_active AND NOT p.is_service) AS people
         FROM users u JOIN tenants t ON t.id = u.tenant_id JOIN roles r ON r.id = u.role_id
        WHERE u.account_id = $1 AND u.is_active ORDER BY u.id`, [accountId]);
  }

  /** Компания без владельца осталась бы без управления: сначала передать права. */
  private static blocked(list: Space[]): Space[] { return list.filter((s) => s.is_owner && s.owners <= 1 && s.people > 1); }
  private static solo(list: Space[]): Space[] { return list.filter((s) => s.people <= 1); }

  private async accountOf(tenantId: string, userId: string): Promise<string> {
    const row = await this.db.one<{ account_id: string | null }>('SELECT account_id::text FROM users WHERE tenant_id = $1 AND id = $2', [tenantId, userId]);
    if (!row?.account_id) throw AppException.notFound('Аккаунт не найден');
    return row.account_id;
  }

  /** Что произойдёт — до того, как человек введёт пароль. */
  async plan(tenantId: string, userId: string) {
    const list = await this.spaces(await this.accountOf(tenantId, userId));
    return {
      graceDays: GRACE_DAYS,
      spaces: list.map((s) => s.name),
      blocked: AccountDeletionService.blocked(list).map((s) => s.name),
      solo: AccountDeletionService.solo(list).map((s) => s.name),
    };
  }

  async request(tenantId: string, userId: string, password: string) {
    const accountId = await this.accountOf(tenantId, userId);
    const account = await this.accounts.findById(accountId);
    if (!account || !(await argon2.verify(account.password_hash, password))) throw AppException.validation('Пароль неверный');
    const list = await this.spaces(accountId);
    const blocked = AccountDeletionService.blocked(list);
    if (blocked.length) {
      throw AppException.conflict(`Вы единственный владелец: ${blocked.map((s) => `«${s.name}»`).join(', ')}. Сначала назначьте владельцем другого сотрудника.`);
    }
    const row = await this.db.one<{ delete_after: Date }>(
      `INSERT INTO account_deletions (account_id, delete_after) VALUES ($1, now() + make_interval(days => $2))
       ON CONFLICT (account_id) WHERE status = 'pending' DO UPDATE SET account_id = EXCLUDED.account_id
       RETURNING delete_after`, [accountId, GRACE_DAYS]);
    await this.db.query(`UPDATE mobile_devices SET push_token = NULL WHERE user_id = ANY($1::bigint[])`, [list.map((s) => s.user_id)]);
    for (const s of list) await this.sessions.revokeOthers(s.user_id);
    return { deleteAfter: row!.delete_after };
  }

  /** Человек вошёл снова — значит, передумал. Все сеансы при запросе закрыты, старый сюда не дойдёт. */
  async cancelOnReturn(accountId: string, tenantId: string, userId: string): Promise<void> {
    const row = await this.db.one(
      `UPDATE account_deletions SET status = 'cancelled', finished_at = now() WHERE account_id = $1 AND status = 'pending' RETURNING id`, [accountId]);
    if (!row) return;
    await this.push.personal({
      tenantId, userId, eventKey: 'account.deletion_cancelled', path: '/profile/security', toast: true,
      title: 'Удаление аккаунта отменено', body: 'Вы вошли снова, поэтому аккаунт остаётся. Удалить его можно в профиле, на вкладке «Безопасность».',
    });
  }

  async sweep(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let n = 0;
    try {
      const due = await this.db.many<{ id: string; account_id: string }>(
        `SELECT id::text, account_id::text FROM account_deletions WHERE status = 'pending' AND delete_after <= now() ORDER BY id LIMIT 50`);
      for (const d of due) {
        try { if (await this.erase(d.id, d.account_id)) n += 1; }
        catch (e) { this.log.warn(`удаление аккаунта ${d.account_id}: ${(e as Error).message}`); }
      }
    } catch (e) { this.log.warn(`проход не удался: ${(e as Error).message}`); }
    finally { this.busy = false; }
    return n;
  }

  private async erase(id: string, accountId: string): Promise<boolean> {
    const list = await this.spaces(accountId);
    // за две недели человек мог остаться единственным владельцем: компанию без управления не бросаем
    if (AccountDeletionService.blocked(list).length) { this.log.warn(`аккаунт ${accountId}: единственный владелец, удаление отложено`); return false; }
    const solo = AccountDeletionService.solo(list).map((s) => s.tenant_id);
    const done = await this.db.withTransaction(async (c) => {
      const own = await c.query(`UPDATE account_deletions SET status = 'done', finished_at = now(), solo_tenants = $2::jsonb WHERE id = $1 AND status = 'pending' RETURNING id`, [id, JSON.stringify(solo)]);
      if (!own.rows.length) return false; // отменил в последнюю секунду
      const ids = (await c.query<{ id: string }>('SELECT id::text FROM users WHERE account_id = $1', [accountId])).rows.map((r) => r.id);
      for (const t of ['telegram_accounts', 'google_accounts', 'mail_accounts', 'calendar_caldav_accounts', 'mobile_devices', 'user_browsers', 'api_tokens', 'notification_inbox', 'refresh_tokens']) {
        await c.query(`DELETE FROM ${t} WHERE user_id = ANY($1::bigint[])`, [ids]);
      }
      await c.query(
        `UPDATE users SET is_active = FALSE, full_name = 'Удалённый сотрудник', email = 'deleted-' || id || '@deleted.invalid', password_hash = '!',
                phone = NULL, birth_date = NULL, avatar_file_id = NULL, contact_whatsapp = NULL, unsubscribe_token = NULL,
                account_id = NULL, updated_at = now()
          WHERE id = ANY($1::bigint[])`, [ids]);
      await c.query('DELETE FROM password_resets WHERE account_id = $1', [accountId]);
      await c.query('DELETE FROM accounts WHERE id = $1', [accountId]);
      return true;
    });
    if (!done) return false;
    // «Доступы» и другие разделы узнают об уходе так же, как при отключении руководителем
    for (const s of list) if (!solo.includes(s.tenant_id)) await afterLeave(s.tenant_id, s.user_id);
    if (solo.length) this.log.warn(`аккаунт ${accountId} удалён; остались пространства без людей: ${solo.join(', ')}`);
    return true;
  }
}
