import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { assigneeOwesSql, personalDeadlineSql, stageSql } from '../tasks/responsibility';

export type NavCountsRow = {
  decide: number;
  today: number;
  risks: number;
};

@Injectable()
export class NavRepository {
  constructor(private readonly db: DbService) {}

  /**
   * Все счётчики одним запросом.
   *
   * Три отдельных запроса ради трёх чисел — это три похода в базу на каждый показ
   * панели, то есть на каждое переключение раздела. Скалярные подзапросы считаются
   * за один проход и по тем же индексам, что и списки задач.
   *
   * @param endOfDay конец сегодняшнего дня в часовом поясе пользователя (UTC-метка)
   * @param withRisks считать ли общий по организации счётчик просрочки (только руководителям)
   */
  /** #5118 п. 8: черновики задач со созвонов, которые ждут разбора человеком (как «Итоги после звонка»). */
  async meetingDrafts(tenantId: string, userId: string): Promise<number> {
    const r = await this.db.one<{ n: number }>(
      `SELECT COALESCE(SUM((SELECT count(*) FROM meeting_task_drafts d WHERE d.meeting_id = r.meeting_id AND d.status = 'pending')), 0)::int AS n
         FROM meeting_postcall_reviews r
        WHERE r.tenant_id = $1 AND r.owner_id = $2 AND r.status IN ('processing', 'review_required')
          AND r.created_at > now() - interval '14 days'`,
      [tenantId, userId],
    );
    return r?.n ?? 0;
  }

  counts(tenantId: string, userId: string, endOfDay: Date, withRisks: boolean): Promise<NavCountsRow | null> {
    return this.db.one<NavCountsRow>(
      `SELECT
         (SELECT COUNT(*) FROM tasks t
            JOIN projects p ON p.id = t.project_id
            JOIN board_columns bc ON bc.id = t.column_id
           WHERE t.tenant_id = $1 AND t.deleted_at IS NULL
             AND t.created_by = $2
             AND (t.assignee_id IS NULL OR t.assignee_id <> $2)
             AND t.closed_at IS NULL
             AND p.status <> 'archived'
             AND ${stageSql('t')} IN ('testing', 'review', 'approval'))::int AS decide,
         (SELECT COUNT(*) FROM tasks t
            JOIN projects p ON p.id = t.project_id
           WHERE t.tenant_id = $1 AND t.deleted_at IS NULL
             AND t.assignee_id = $2
             AND t.closed_at IS NULL
             AND p.status <> 'archived'
             -- ТЗ-30: «сегодня» — то, что на мне; сданное на проверку не горит у меня
             AND ${assigneeOwesSql('t')}
             AND ${personalDeadlineSql('t')} IS NOT NULL
             AND ${personalDeadlineSql('t')} <= $3)::int AS today,
         (CASE WHEN $4 THEN (
            SELECT COUNT(*) FROM tasks t
              JOIN projects p ON p.id = t.project_id
             WHERE t.tenant_id = $1 AND t.deleted_at IS NULL
               AND t.closed_at IS NULL
               AND p.status <> 'archived'
               AND t.deadline_at IS NOT NULL
               AND t.deadline_at < now())
          ELSE 0 END)::int AS risks`,
      [tenantId, userId, endOfDay, withRisks],
    );
  }
}
