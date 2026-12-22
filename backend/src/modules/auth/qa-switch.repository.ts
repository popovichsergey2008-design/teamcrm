import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';

/** #1562: таблица допуска qa_switch_access. Только чтение — строки ставят руками. */
@Injectable()
export class QaSwitchRepository {
  constructor(private readonly db: DbService) {}

  /** На кого этот человек может переключиться в своей организации (только активные цели). */
  targetsOf(tenantId: string, userId: string) {
    return this.db.many<{ id: string; full_name: string }>(
      `SELECT t.id::text, t.full_name
         FROM qa_switch_access a
         JOIN users t ON t.id = a.target_user_id AND t.tenant_id = a.tenant_id AND t.is_active
        WHERE a.tenant_id = $1 AND a.user_id = $2
        ORDER BY a.created_at, t.id`,
      [tenantId, userId],
    );
  }

  async hasAccess(tenantId: string, userId: string, targetId: string): Promise<boolean> {
    const row = await this.db.one<{ ok: number }>(
      `SELECT 1 AS ok FROM qa_switch_access
        WHERE tenant_id = $1 AND user_id = $2 AND target_user_id = $3`,
      [tenantId, userId, targetId],
    );
    return !!row;
  }

  /** Человек этой организации — для проверок и для подписи в журнале. */
  person(tenantId: string, id: string) {
    return this.db.one<{ id: string; tenant_id: string; is_active: boolean; full_name: string }>(
      `SELECT id::text, tenant_id::text, is_active, full_name FROM users WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
  }

  /** Мобильное устройство текущей сессии — в журнал «откуда». */
  async deviceOf(sessionId?: string): Promise<string | null> {
    if (!sessionId) return null;
    const row = await this.db.one<{ device_id: string | null }>(
      `SELECT device_id::text FROM refresh_tokens WHERE id = $1`, [sessionId],
    );
    return row?.device_id ?? null;
  }

  /**
   * #5272: при каждом входе «как тестовый» его личное состояние — с нуля: уведомления,
   * «Фокус дня» и брифы, стикеры, разговоры с ботом и ИИ, отметки прочитанного, обучение
   * и настройки меню, статус. Задачи, которые он завёл сам, — в корзину. Задачи и проекты,
   * которые ему поставили другие (исходные данные сценариев), и общие чаты не трогаем.
   * Каждая таблица — отдельным запросом: не удалилось что-то одно — остальное сброшено.
   */
  async resetTarget(tenantId: string, userId: string): Promise<{ table: string; rows: number }[]> {
    const steps: [string, string][] = [
      ['notification_inbox', `DELETE FROM notification_inbox WHERE user_id = $2 AND tenant_id = $1`],
      ['focus_day_plans', `DELETE FROM focus_day_plans WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['daily_brief_snapshots', `DELETE FROM daily_brief_snapshots WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['focus_brief_events', `DELETE FROM focus_brief_events WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['focus_habit_sends', `DELETE FROM focus_habit_sends WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['assistant_pings', `DELETE FROM assistant_pings WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['agent_loop_messages', `DELETE FROM agent_loop_messages WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['ai_actions', `DELETE FROM ai_actions WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['ai_tool_actions', `DELETE FROM ai_tool_actions WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['ai_sessions', `DELETE FROM ai_sessions WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['stickers', `DELETE FROM stickers WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['sticker_prefs', `DELETE FROM sticker_prefs WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['task_reads', `DELETE FROM task_reads WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['task_comment_reads', `DELETE FROM task_comment_reads WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['task_focus_notes', `DELETE FROM task_focus_notes WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['task_followups', `DELETE FROM task_followups WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['bot_week_sends', `DELETE FROM bot_week_sends WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['calendar_user_prefs', `DELETE FROM calendar_user_prefs WHERE user_id = $2 AND $1::bigint IS NOT NULL`],
      ['tasks', `UPDATE tasks SET deleted_at = now() WHERE tenant_id = $1 AND created_by = $2 AND deleted_at IS NULL`],
      // обучение, меню, «Фокус дня» по-новому — как у только что приглашённого
      ['users', `UPDATE users SET ui_prefs = '{}'::jsonb, presence_status = NULL, workday_closed_until = NULL WHERE tenant_id = $1 AND id = $2`],
    ];
    const done: { table: string; rows: number }[] = [];
    for (const [table, sql] of steps) {
      const r = await this.db.query(sql, [tenantId, userId]).catch(() => null);
      if (r) done.push({ table, rows: r.rowCount ?? 0 });
    }
    return done;
  }
}
