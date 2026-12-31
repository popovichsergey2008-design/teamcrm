import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { TasksService } from '../tasks/tasks.service';
import { runsBackground } from '../../common/process-role';
import { LEAD_COLUMNS, LeadInput, leadDeadline, leadDescription, leadTitle, looksTest, normEmail, normPhone, leadMarks, leadWhen, repeatNote } from './lead-rules';
import { leadAlertText, nameLine, spaceLine, TgAccountInfo, tgAccountText, withTelegram } from './lead-alert-rules';
import { LeadAlertsService } from './lead-alerts.service';
import { onLeadNamed, onLeadPaid, onLeadSignup, onLeadSite } from './lead-hooks';

/**
 * #5268: доска лидов «Продажи QEVO» в пространстве QEVO TEAM.
 *
 * Карточка — обычная задача: исполнитель (Константин) получает её во «Входящих» и в Telegram, как
 * любую поставленную ему задачу; срок — заявка + 15 минут в рабочее время. Одна карточка на
 * человека (почта или телефон), повтор — строкой в той же карточке. Проект виден только
 * участникам (видимость «members»): владельцу доски и ответственному.
 *
 * Настройки — переменными окружения: LEADS_TENANT_ID (2), LEADS_OWNER_ID (115, Boris Chest),
 * LEADS_ASSIGNEE_ID (118, Константин), LEADS_MEMBERS (2, Сергей Попович — #5277). В зарубежной версии (APP_LOCALE=en) выключено.
 */
const PROJECT = 'Продажи QEVO';
const TRIAL_LABEL = 'пробный закончился';
const STAGE: Record<string, string> = { 'Оплатил': 'done', 'Отказ': 'done' };

@Injectable()
export class SalesLeadsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SalesLeads');
  private board: Promise<{ projectId: string; cols: Map<string, string> }> | null = null;
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DbService, private readonly tasks: TasksService, private readonly alerts: LeadAlertsService) {}

  // в тестах (e2e) карточки не нужны: каждая регистрация там иначе ходила бы в базу ещё раз
  get enabled(): boolean { return process.env.APP_LOCALE !== 'en' && process.env.LEADS_ENABLED !== '0' && process.env.NODE_ENV !== 'test'; }
  private get tenantId() { return process.env.LEADS_TENANT_ID || '2'; }
  private get ownerId() { return process.env.LEADS_OWNER_ID || '115'; }
  private get assigneeId() { return process.env.LEADS_ASSIGNEE_ID || '118'; }
  private get extraMembers() { return (process.env.LEADS_MEMBERS ?? '2').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)); }

  onModuleInit(): void {
    if (!this.enabled) return;
    onLeadSignup((p) => this.fromSignup(p.tenantId, p.userId).then(() => undefined).catch((e) => this.log.warn(`регистрация ${p.tenantId}: ${(e as Error).message}`)));
    onLeadNamed((p) => this.named(p.tenantId).catch((e) => this.log.warn(`знакомство ${p.tenantId}: ${(e as Error).message}`)));
    onLeadPaid((p) => this.paid(p.tenantId).catch((e) => this.log.warn(`оплата ${p.tenantId}: ${(e as Error).message}`)));
    // заявки старого приёма сайта и Telegram-бота (/api/public/site/leads) — тоже карточками
    onLeadSite((l) => this.upsert(l).then(() => undefined).catch((e) => this.log.warn(`заявка сайта: ${(e as Error).message}`)));
    if (!runsBackground()) return;
    // раз в час: пробный закончился без оплаты — метка на карточке
    this.timer = setInterval(() => void this.trialEnded().catch((e) => this.log.warn(`пробный: ${(e as Error).message}`)), 60 * 60_000);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  /** Доска: найти или завести проект с колонками и доступом только для двоих. */
  ensureBoard(): Promise<{ projectId: string; cols: Map<string, string> }> {
    this.board ??= this.makeBoard().catch((e) => { this.board = null; throw e; });
    return this.board;
  }

  private async makeBoard() {
    const t = this.tenantId;
    let p = await this.db.one<{ id: string }>(`SELECT id::text FROM projects WHERE tenant_id = $1 AND name = $2 AND status <> 'archived' ORDER BY id LIMIT 1`, [t, PROJECT]);
    if (!p) {
      p = await this.db.one<{ id: string }>(
        `INSERT INTO projects (tenant_id, name, description, owner_user_id, visibility)
         VALUES ($1, $2, 'Лиды и клиенты QEVO: регистрации в приложении и заявки с сайта и бота (#5268). Доступ — Boris Chest, Константин (ведёт лидов) и Сергей Попович (#5277).', $3, 'members')
         RETURNING id::text`, [t, PROJECT, this.ownerId]);
      for (const [i, name] of LEAD_COLUMNS.entries()) {
        await this.db.query(
          `INSERT INTO board_columns (tenant_id, project_id, name, position, stage_type, stage_type_manual) VALUES ($1, $2, $3, $4, $5, TRUE)`,
          [t, p!.id, name, i, STAGE[name] ?? 'work']);
      }
      this.log.log(`доска «${PROJECT}» создана: проект ${p!.id}`);
    }
    await this.db.query(`UPDATE projects SET visibility = 'members' WHERE id = $1 AND visibility <> 'members'`, [p!.id]);
    // #5277: видят трое — владелец доски, ответственный за лидов и Сергей (LEADS_MEMBERS); карточки — на ответственного
    for (const u of [this.ownerId, this.assigneeId, ...this.extraMembers]) {
      await this.db.query(`INSERT INTO project_members (tenant_id, project_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [t, p!.id, u]);
    }
    const rows = await this.db.many<{ id: string; name: string }>(`SELECT id::text, name FROM board_columns WHERE project_id = $1`, [p!.id]);
    return { projectId: p!.id, cols: new Map(rows.map((r) => [r.name, r.id])) };
  }

  /** Новая заявка или повтор той же почты/телефона. */
  async upsert(l: LeadInput): Promise<{ id: string; taskId: string | null; duplicate: boolean }> {
    const email = normEmail(l.email); const phone = normPhone(l.phone);
    const t = this.tenantId;
    // #5570: проверочная заявка — сообщение с «ТЕСТ» и без звука
    const test = looksTest((l.email ?? '').split('@')[0], l.name, l.company);
    const about = { spaceId: l.spaceTenantId ?? null, silent: test };
    const dup = await this.db.one<{ id: string; task_id: string | null; gone: boolean }>(
      `SELECT l.id::text, l.task_id::text, (k.id IS NULL OR k.deleted_at IS NOT NULL) AS gone FROM sales_leads l LEFT JOIN tasks k ON k.id = l.task_id
        WHERE l.tenant_id = $1 AND (($2::text IS NOT NULL AND l.email_norm = $2) OR ($3::text IS NOT NULL AND l.phone_norm = $3))
        ORDER BY (k.deleted_at IS NULL) DESC, l.id LIMIT 1`, [t, email, phone]);
    // #5778: карточку удалили, а человек написал снова — нужна новая: в удалённой заявку никто не увидит
    if (dup && !dup.gone) {
      await this.fillContacts(dup.id, email, phone, l.spaceTenantId);
      if (dup.task_id) await this.note(dup.task_id, repeatNote(l));
      // #5460: повтор — тоже человек, который ждёт ответа
      await this.alerts.push(dup.task_id, leadAlertText(l, { url: await this.cardUrl(dup.task_id), repeat: true, test }), about);
      return { id: dup.id, taskId: dup.task_id, duplicate: true };
    }
    let taskId: string;
    try {
      taskId = await this.createCard(l);
    } catch (e) {
      // #5460 п. 4: карточка не создалась — лид всё равно не теряется, контакты уходят Борису
      await this.alerts.push(null, leadAlertText(l, { url: null, failed: true, test }), about);
      throw e;
    }
    await this.alerts.push(taskId, leadAlertText(l, { url: await this.cardUrl(taskId), test }), about);
    if (dup) {
      await this.db.query('UPDATE sales_leads SET task_id = $2, updated_at = now() WHERE id = $1', [dup.id, taskId]);
      await this.fillContacts(dup.id, email, phone, l.spaceTenantId);
      this.log.log(`лид: новая карточка ${taskId} вместо удалённой (${l.source})`);
      return { id: dup.id, taskId, duplicate: false };
    }
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO sales_leads (tenant_id, task_id, email_norm, phone_norm, space_tenant_id, source) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING RETURNING id::text`,
      [t, taskId, email, phone, l.spaceTenantId ?? null, l.source.slice(0, 120)]);
    this.log.log(`лид: карточка ${taskId} (${l.source})`);
    return { id: row?.id ?? '', taskId, duplicate: false };
  }

  /** Дописать то, чего о человеке ещё не знали. Почта или телефон заняты другим лидом — оставляем как есть. */
  private async fillContacts(id: string, email: string | null, phone: string | null, spaceTenantId?: string | null): Promise<void> {
    await this.db.query(
      `UPDATE sales_leads SET email_norm = COALESCE(email_norm, $2), phone_norm = COALESCE(phone_norm, $3),
              space_tenant_id = COALESCE(space_tenant_id, $4::bigint), updated_at = now() WHERE id = $1`,
      [id, email, phone, spaceTenantId ?? null]).catch(() => undefined);
  }

  private async createCard(l: LeadInput): Promise<string> {
    const { projectId, cols } = await this.ensureBoard();
    const task = await this.tasks.create(this.tenantId, {
      projectId, columnId: cols.get('Новый лид'), title: leadTitle(l), description: leadDescription(l),
      assigneeId: this.assigneeId, deadlineAt: leadDeadline(l.at).toISOString(), watcherIds: [this.ownerId],
      confirmedWithoutTags: true, confirmWorkload: true,
    } as never, this.ownerId) as { id: string | number };
    return String(task.id);
  }

  /** Ссылка на карточку. Доска недоступна — сообщение уйдёт без ссылки. */
  private async cardUrl(taskId: string | null): Promise<string | null> {
    if (!taskId) return null;
    const row = await this.db.one<{ project_id: string }>(`SELECT project_id::text FROM tasks WHERE id = $1`, [taskId]).catch(() => null);
    const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
    return row ? `${base}/projects/${row.project_id}/task/${taskId}` : null;
  }

  /** Строка в обсуждение карточки — без автора, только для своих. */
  private async note(taskId: string, body: string) {
    await this.db.query(
      `INSERT INTO task_comments (tenant_id, task_id, author_id, body, is_client_visible, is_system) VALUES ($1, $2, NULL, $3, FALSE, TRUE)`,
      [this.tenantId, taskId, body]);
  }

  /** Карточка из регистрации: почта, метки, партнёр, согласие — из регистрации (п. 2). */
  async fromSignup(spaceTenantId: string, userId: string) {
    const r = await this.db.one<{
      email: string; full_name: string | null; tenant_name: string | null; is_test: boolean; at: Date;
      src: string | null; med: string | null; camp: string | null; cont: string | null; term: string | null; yclid: string | null; partner: string | null; consent_at: Date | null;
    }>(
      `SELECT u.email, u.full_name, t.name AS tenant_name, t.is_test, COALESCE(a.signup_at, u.created_at) AS at,
              a.signup_utm_source AS src, a.signup_utm_medium AS med, a.signup_utm_campaign AS camp, a.signup_utm_content AS cont,
              a.signup_utm_term AS term, a.signup_yclid AS yclid, COALESCE(a.partner_code, t.signup_ref) AS partner,
              (SELECT min(pc.accepted_at) FROM policy_consents pc WHERE pc.user_id = u.id AND pc.policy = 'privacy') AS consent_at
         FROM users u JOIN tenants t ON t.id = u.tenant_id LEFT JOIN signup_attribution a ON a.tenant_id = t.id
        WHERE u.id = $1 AND t.id = $2`, [userId, spaceTenantId]);
    if (!r) return null;
    const placeholderName = !r.full_name || r.full_name === r.email.split('@')[0];
    const lead: LeadInput = {
      name: placeholderName ? null : r.full_name, company: r.tenant_name === 'Моё пространство' ? null : r.tenant_name,
      email: r.email, source: 'Регистрация в приложении',
      utm: { utm_source: r.src === 'direct' ? null : r.src, utm_medium: r.med, utm_campaign: r.camp, utm_content: r.cont, utm_term: r.term, yclid: r.yclid },
      partner: r.partner, spaceTenantId, consent: { given: !!r.consent_at, at: r.consent_at }, at: new Date(r.at),
    };
    // #5307: тестовые регистрации — не лиды, карточки нет; #5570: сообщение о них — «ТЕСТ», без звука
    if (r.is_test || looksTest(r.email.split('@')[0], r.full_name, r.tenant_name)) {
      await this.alerts.push(null, leadAlertText(lead, { url: null, test: true }), { spaceId: spaceTenantId, silent: true });
      return null;
    }
    return this.upsert(lead);
  }

  /**
   * #5461 п. 4: человек ответил боту — строка в его карточку и сообщение Борису. Карточки нет
   * (тестовая регистрация, удалили) — заводим: ответ должен увидеть живой человек.
   */
  async botReply(p: { spaceTenantId: string; userId: string; text: string; about: string; stop?: boolean }): Promise<void> {
    const { taskId, lead: l, email, phone, tg } = await this.cardOf(p.spaceTenantId, p.userId, { source: 'Ответ в Telegram-боте', message: p.text, at: new Date() });
    const head = p.stop ? 'Попросил больше не писать в Telegram' : `Ответ в Telegram-боте на сообщение ${p.about}`;
    await this.note(taskId, `${head}:\n«${p.text.slice(0, 2000)}»`);
    const url = await this.cardUrl(taskId);
    await this.alerts.push(taskId, [
      head, '', `«${p.text.slice(0, 2000)}»`, '',
      `Кто: ${[l.name, l.company ? `«${l.company}»` : null].filter(Boolean).join(', ') || '—'}`,
      `Почта: ${email}`, phone ? `WhatsApp или ник: ${phone}` : null, tg ? `Telegram: ${tgAccountText(tg)}` : null, url ? `Карточка: ${url}` : null,
    ].filter((x) => x !== null).join('\n'));
  }

  /** #5513: подключил бота — аккаунт Telegram в карточку; notify — сообщить о нём. */
  async telegramLinked(p: { spaceTenantId: string; userId: string; tg: TgAccountInfo; at: Date; notify: boolean }): Promise<void> {
    const { taskId, lead: l, email } = await this.cardOf(p.spaceTenantId, p.userId, { source: 'Подключил Telegram-бота', at: p.at });
    const card = await this.db.one<{ description: string | null }>(`SELECT description FROM tasks WHERE id = $1`, [taskId]);
    const next = withTelegram(card?.description ?? null, p.tg);
    if (next !== null) {
      await this.db.query(`UPDATE tasks SET description = $2, updated_at = now() WHERE id = $1`, [taskId, next]);
      await this.note(taskId, `Подключил Telegram-бота ${leadWhen(p.at)} (МСК). Аккаунт: ${tgAccountText(p.tg)}`);
    }
    if (!p.notify) return;
    const url = await this.cardUrl(taskId);
    await this.alerts.push(taskId, [
      'Новый лид подключил Telegram-бота', '',
      nameLine(l.name), spaceLine(l.company, p.spaceTenantId),
      `Почта: ${email}`, `Telegram: ${tgAccountText(p.tg)}`, `Метки: ${leadMarks(l) || '—'}`, `Время: ${leadWhen(p.at)} (МСК)`,
      '', url ? `Карточка: ${url}` : null,
    ].filter((x) => x !== null).join('\n'), { spaceId: p.spaceTenantId });
  }

  /** Карточка человека по его пространству или почте; нет или удалена — заводим одну. */
  private async cardOf(spaceTenantId: string, userId: string, more: Pick<LeadInput, 'source' | 'message' | 'at'>) {
    const u = await this.db.one<{
      email: string; full_name: string | null; space: string | null; phone: string | null; linked: boolean; tg_nick: string | null; tg_name: string | null;
      src: string | null; med: string | null; camp: string | null; cont: string | null; term: string | null; yclid: string | null; partner: string | null;
    }>(
      `SELECT u.email, u.full_name, t.name AS space, u.contact_whatsapp AS phone, (ta.id IS NOT NULL) AS linked,
              COALESCE(ta.username, b.username) AS tg_nick, COALESCE(ta.tg_name, b.first_name) AS tg_name,
              a.signup_utm_source AS src, a.signup_utm_medium AS med, a.signup_utm_campaign AS camp, a.signup_utm_content AS cont,
              a.signup_utm_term AS term, a.signup_yclid AS yclid, COALESCE(a.partner_code, t.signup_ref) AS partner
         FROM users u JOIN tenants t ON t.id = u.tenant_id
         LEFT JOIN signup_attribution a ON a.tenant_id = t.id
         LEFT JOIN telegram_accounts ta ON ta.user_id = u.id AND ta.tenant_id = t.id
         LEFT JOIN telegram_bot_users b ON b.telegram_user_id = ta.telegram_user_id
        WHERE u.id = $1 AND t.id = $2`,
      [userId, spaceTenantId]);
    if (!u) throw new Error('пользователь не найден');
    const l: LeadInput = {
      name: u.full_name && u.full_name !== u.email.split('@')[0] ? u.full_name : null, company: u.space === 'Моё пространство' ? null : u.space,
      email: u.email, phone: u.phone, spaceTenantId, partner: u.partner,
      utm: { utm_source: u.src === 'direct' ? null : u.src, utm_medium: u.med, utm_campaign: u.camp, utm_content: u.cont, utm_term: u.term, yclid: u.yclid },
      ...more,
    };
    const lead = await this.db.one<{ id: string; task_id: string | null }>(
      `SELECT l.id::text, k.id::text AS task_id FROM sales_leads l LEFT JOIN tasks k ON k.id = l.task_id AND k.deleted_at IS NULL
        WHERE l.tenant_id = $1 AND (l.space_tenant_id = $2 OR l.email_norm = $3) ORDER BY (k.id IS NOT NULL) DESC, l.id LIMIT 1`,
      [this.tenantId, spaceTenantId, normEmail(u.email)]);
    let taskId = lead?.task_id ?? null;
    if (!taskId) {
      taskId = await this.createCard(l);
      await this.db.query(
        lead ? `UPDATE sales_leads SET task_id = $2, updated_at = now() WHERE id = $1`
          : `INSERT INTO sales_leads (tenant_id, task_id, email_norm, space_tenant_id, source) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        lead ? [lead.id, taskId] : [this.tenantId, taskId, normEmail(u.email), spaceTenantId, more.source]);
    }
    return { taskId, lead: l, email: u.email, phone: u.phone, tg: u.linked ? { username: u.tg_nick, name: u.tg_name } as TgAccountInfo : null };
  }

  /** «Давайте познакомимся»: имя и компания — в название карточки и в поля. */
  async named(spaceTenantId: string) {
    const r = await this.db.one<{ full_name: string; name: string; email: string; is_test: boolean }>(
      `SELECT u.full_name, t.name, u.email, t.is_test FROM tenants t JOIN users u ON u.tenant_id = t.id
         JOIN roles ro ON ro.id = u.role_id AND ro.code = 'owner' WHERE t.id = $1 ORDER BY u.id LIMIT 1`, [spaceTenantId]);
    if (!r) return;
    const name = r.full_name && r.full_name !== r.email.split('@')[0] ? r.full_name : null;
    const company = r.name && r.name !== 'Моё пространство' ? r.name : null;
    if (!name && !company) return;
    // #5570: сначала сообщения в Telegram — их дополняем, даже если карточки нет (тестовая регистрация)
    const test = r.is_test || looksTest(name, company, r.email.split('@')[0]);
    await this.alerts.renamed({ spaceId: spaceTenantId, name, company, test }).catch((e) => this.log.warn(`дополнить сообщение: ${(e as Error).message}`));
    const lead = await this.db.one<{ task_id: string | null }>(`SELECT task_id::text FROM sales_leads WHERE tenant_id = $1 AND space_tenant_id = $2 LIMIT 1`, [this.tenantId, spaceTenantId]);
    if (!lead?.task_id) return;
    // #5307: назвались «Тест …» / «ТЕСТ …» — это проверка, а не человек: карточку в корзину
    if (test) {
      await this.tasks.remove(this.tenantId, lead.task_id, this.ownerId).catch((e) => this.log.warn(`тестовая карточка: ${(e as Error).message}`));
      await this.db.query(`UPDATE sales_leads SET task_id = NULL, updated_at = now() WHERE tenant_id = $1 AND space_tenant_id = $2`, [this.tenantId, spaceTenantId]);
      return;
    }
    const changed = await this.db.one(
      // #5570: название правим, пока его не переписал человек; строки имени и компании — если они пустые
      `UPDATE tasks SET title = CASE WHEN title IN ($5, $6, $7) THEN $2 ELSE title END,
              description = regexp_replace(regexp_replace(description, '^Имя: —$', $3, 'n'), '^Компания: —$', $4, 'n'), updated_at = now()
        WHERE id = $1 AND (title IN ($5, $6, $7) AND title <> $2 OR ($6 <> '' AND description ~ '(?n)^Имя: —$') OR ($7 <> '' AND description ~ '(?n)^Компания: —$'))
        RETURNING id`,
      [lead.task_id, leadTitle({ name, company, email: r.email }), `Имя: ${name ?? '—'}`, `Компания: ${company ?? '—'}`, r.email, name ?? '', company ?? '']);
    if (changed) await this.note(lead.task_id, `Назвались: ${[name, company ? `«${company}»` : null].filter(Boolean).join(', ')}.`);
  }

  /** Оплатил — карточка в «Оплатил». */
  async paid(spaceTenantId: string) {
    const lead = await this.db.one<{ id: string; task_id: string | null }>(
      `SELECT id::text, task_id::text FROM sales_leads WHERE tenant_id = $1 AND space_tenant_id = $2 AND paid_at IS NULL LIMIT 1`, [this.tenantId, spaceTenantId]);
    if (!lead) return;
    await this.db.query(`UPDATE sales_leads SET paid_at = now(), updated_at = now() WHERE id = $1`, [lead.id]);
    if (!lead.task_id) return;
    const { cols } = await this.ensureBoard();
    const col = cols.get('Оплатил');
    if (col) await this.tasks.move(this.tenantId, lead.task_id, { columnId: col, position: 0, confirmGate: true } as never, this.ownerId).catch((e) => this.log.warn(`перенос в «Оплатил»: ${(e as Error).message}`));
    await this.note(lead.task_id, 'Пространство оплатило подписку — карточка в «Оплатил».');
  }

  /** Пробный закончился без оплаты: метка, карточка остаётся на месте (п. 2). */
  async trialEnded(): Promise<number> {
    const rows = await this.db.many<{ id: string; task_id: string }>(
      `SELECT l.id::text, l.task_id::text FROM sales_leads l
         JOIN tenants t ON t.id = l.space_tenant_id
         LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
        WHERE l.tenant_id = $1 AND l.task_id IS NOT NULL AND l.paid_at IS NULL AND l.trial_ended_at IS NULL
          AND s.current_period_end IS NULL AND NOT COALESCE(s.complimentary, FALSE)
          AND COALESCE(s.trial_ends_at, t.trial_ends_at) < now()`, [this.tenantId]);
    if (!rows.length) return 0;
    const label = await this.db.one<{ id: string }>(
      `INSERT INTO labels (tenant_id, name, color) VALUES ($1, $2, '#d97706')
       ON CONFLICT DO NOTHING RETURNING id::text`, [this.tenantId, TRIAL_LABEL])
      ?? await this.db.one<{ id: string }>(`SELECT id::text FROM labels WHERE tenant_id = $1 AND name = $2 LIMIT 1`, [this.tenantId, TRIAL_LABEL]);
    for (const r of rows) {
      if (label) await this.db.query(`INSERT INTO task_labels (tenant_id, task_id, label_id, confirmed_at) VALUES ($1, $2, $3, now()) ON CONFLICT DO NOTHING`, [this.tenantId, r.task_id, label.id]).catch(() => undefined);
      await this.db.query(`UPDATE sales_leads SET trial_ended_at = now(), updated_at = now() WHERE id = $1`, [r.id]);
      await this.note(r.task_id, 'Пробный период закончился без оплаты.');
    }
    return rows.length;
  }
}
