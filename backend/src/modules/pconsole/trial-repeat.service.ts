import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { findRepeats, mailKey, phoneKey, RepeatMatch, RepeatProfile, SAME_TASKS, sitesOf } from './trial-repeat-rules';

const TTL_MS = 60_000;
const uniq = (v: (string | null | undefined)[]) => [...new Set(v.filter((x): x is string => !!x))];

/**
 * #5687: отметки «Возможно, повторный пробный». Считаются по запросу консоли сразу по всем
 * пространствам, поэтому старые проверяются наравне с новыми. Наружу уходят только виды
 * совпадений и их число: названия задач, почты и телефоны консоль не показывает.
 */
@Injectable()
export class TrialRepeatService {
  private cache: { at: number; v: Record<string, RepeatMatch[]> } | null = null;
  constructor(private readonly db: DbService) {}

  async all(): Promise<Record<string, RepeatMatch[]>> {
    if (this.cache && Date.now() - this.cache.at < TTL_MS) return this.cache.v;
    const [tenants, people, telegrams, browsers, invites, projects, tasks, dismissed] = await Promise.all([
      this.db.many<{ id: string; name: string; created_at: Date; trial_ends_at: Date }>(
        `SELECT t.id::text, t.name, t.created_at, COALESCE(s.trial_ends_at, t.trial_ends_at, t.created_at + interval '14 days') AS trial_ends_at
           FROM tenants t LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id WHERE NOT t.is_platform`),
      this.db.many<{ tenant_id: string; owner: boolean; email: string | null; phone: string | null; whatsapp: string | null }>(
        `SELECT u.tenant_id::text, r.code = 'owner' AS owner, u.email, u.phone, u.contact_whatsapp AS whatsapp
           FROM users u JOIN roles r ON r.id = u.role_id WHERE NOT u.is_service AND r.code <> 'client'`),
      this.db.many<{ tenant_id: string; k: string }>(
        `SELECT a.tenant_id::text, a.telegram_user_id::text AS k FROM telegram_accounts a
           JOIN users u ON u.id = a.user_id JOIN roles r ON r.id = u.role_id AND r.code = 'owner'
         UNION SELECT b.tenant_id::text, b.telegram_user_id::text FROM telegram_bot_users b
           JOIN users u ON u.id = b.user_id JOIN roles r ON r.id = u.role_id AND r.code = 'owner' WHERE b.tenant_id IS NOT NULL`),
      // свой номер браузера, устройство приложения и номер браузера в Метрике (он есть и у прошлых регистраций)
      this.db.many<{ tenant_id: string; k: string }>(
        `SELECT b.tenant_id::text, 'b:' || b.browser_id::text AS k FROM user_browsers b
           JOIN users u ON u.id = b.user_id JOIN roles r ON r.id = u.role_id AND r.code = 'owner'
         UNION SELECT d.tenant_id::text, 'd:' || d.device_uuid::text FROM mobile_devices d
           JOIN users u ON u.id = d.user_id JOIN roles r ON r.id = u.role_id AND r.code = 'owner'
         UNION SELECT s.tenant_id::text, 'm:' || s.signup_ym_client_id::text FROM signup_attribution s
          WHERE s.signup_ym_client_id IS NOT NULL AND s.tenant_id IS NOT NULL`),
      this.db.many<{ tenant_id: string; email: string }>(`SELECT tenant_id::text, email FROM invites WHERE email IS NOT NULL AND client_id IS NULL`),
      this.db.many<{ tenant_id: string; text: string }>(
        `SELECT tenant_id::text, left(concat_ws(' ', name, description, mission), 4000) AS text FROM projects WHERE NOT is_demo`),
      // название, которое встречается у многих компаний, — шаблон или пример, а не совпадение
      this.db.many<{ a: string; b: string; n: number }>(
        `WITH tt AS (SELECT DISTINCT t.tenant_id, lower(btrim(t.title)) AS k FROM tasks t JOIN projects p ON p.id = t.project_id AND NOT p.is_demo
                      WHERE t.deleted_at IS NULL AND length(btrim(t.title)) >= 6),
              rare AS (SELECT k FROM tt GROUP BY k HAVING count(*) BETWEEN 2 AND 3)
         SELECT x.tenant_id::text AS a, y.tenant_id::text AS b, count(*)::int AS n
           FROM rare JOIN tt x USING (k) JOIN tt y USING (k) WHERE x.tenant_id < y.tenant_id
          GROUP BY 1, 2 HAVING count(*) >= $1`, [SAME_TASKS]),
      this.db.many<{ tenant_id: string; other_tenant_id: string }>(`SELECT tenant_id::text, other_tenant_id::text FROM trial_repeat_dismissed`),
    ]);
    const group = <T extends { tenant_id: string }>(rows: T[]) => {
      const m = new Map<string, T[]>();
      for (const r of rows) { const l = m.get(r.tenant_id); if (l) l.push(r); else m.set(r.tenant_id, [r]); }
      return (id: string) => m.get(id) ?? [];
    };
    const [who, tg, br, inv, pr] = [group(people), group(telegrams), group(browsers), group(invites), group(projects)];
    const profiles = tenants.map((t): RepeatProfile => {
      const owners = who(t.id).filter((p) => p.owner);
      const emails = uniq(owners.map((p) => mailKey(p.email)));
      return {
        id: t.id, name: t.name, createdAt: new Date(t.created_at), trialEndsAt: new Date(t.trial_ends_at), emails,
        phones: uniq(owners.flatMap((p) => [phoneKey(p.phone), phoneKey(p.whatsapp)])),
        telegrams: uniq(tg(t.id).map((x) => x.k)), browsers: uniq(br(t.id).map((x) => x.k)),
        colleagues: uniq([...who(t.id).filter((p) => !p.owner), ...inv(t.id)].map((p) => mailKey(p.email))).filter((e) => !emails.includes(e)),
        sites: uniq(pr(t.id).flatMap((p) => sitesOf(p.text))),
      };
    });
    const v = findRepeats(profiles, new Map(tasks.map((x) => [`${x.a}:${x.b}`, x.n])), new Set(dismissed.map((d) => `${d.tenant_id}:${d.other_tenant_id}`)));
    this.cache = { at: Date.now(), v };
    return v;
  }

  /** «Это другой человек»: эта пара больше не отмечается. */
  async dismiss(tenantId: string, otherId: string, accountId: string): Promise<boolean> {
    const r = await this.db.query(
      `INSERT INTO trial_repeat_dismissed (tenant_id, other_tenant_id, by_account_id)
       SELECT a.id, b.id, $3 FROM tenants a, tenants b WHERE a.id = $1 AND b.id = $2 AND a.id <> b.id
       ON CONFLICT (tenant_id, other_tenant_id) DO UPDATE SET by_account_id = EXCLUDED.by_account_id`, [tenantId, otherId, accountId]);
    this.cache = null;
    return !!r.rowCount;
  }
}
