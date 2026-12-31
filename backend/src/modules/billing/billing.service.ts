import { PartnersService } from '../partners/partners.service';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/http/app-exception';
import { serverIsEn } from '../../common/time/human';
import { enUnpaid } from '../auth/letters-en';
import { trialLettersOn } from '../auth/trial-letters';
import { amountValue, effective, Effective, extendPeriod, moveFor, moveKey, movePrice, moveReady, noticeDue, periodLabel, periodPrice, PriceMove, TEAM_BONUS_INVITES, TEAM_BONUS_MONTHS, TRIAL_DAYS, USD_PRICE, trialGrantBlock, trialGrantEnd } from './billing-rules';
import { BillingRepository, PlanRow, TenantSubRow } from './billing.repository';
import { billingLetter, companyBonusLetter, priceMoveLetter, teamBonusLetter } from './billing-letters';
import { CompanyReferralService } from './company-referral.service';
import { emitLeadPaid } from '../sales-leads/lead-hooks';
import { ProviderPayment, Receipt, YooKassaClient, YooKassaError } from './yookassa.client';

import { runsBackground } from '../../common/process-role';
/** Сколько живёт решение «можно ли писать» для компании: на каждый запрос в базу не ходим. */
const STATE_TTL_MS = 30_000;
const TICK_MS = 10 * 60_000;

/**
 * Подписка компании и оплата через ЮKassa (мастер-план релиза, этап 4).
 *
 * Источник истины об оплате — сама ЮKassa: уведомлению верим только после того, как
 * спросили платёж по его id (уведомления ЮKassa не подписаны). Повторное уведомление
 * и повторная проверка не продлят подписку дважды — платёж учитывается один раз.
 */
@Injectable()
export class BillingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Billing');
  private readonly kassa: YooKassaClient | null;
  private readonly autopayAllowed: boolean;
  private readonly cache = new Map<string, { at: number; eff: Effective }>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly repo: BillingRepository,
    private readonly config: ConfigService,
    /** #5039: скидка 5 % клиентам партнёров. */
    @Optional() private readonly partners?: PartnersService,
    /** #5755: месяц за приведённую компанию. */
    @Optional() private readonly companies?: CompanyReferralService,
  ) {
    const shop = String(config.get('YOOKASSA_SHOP_ID') ?? '').trim();
    const key = String(config.get('YOOKASSA_SECRET_KEY') ?? '').trim();
    this.kassa = shop && key ? new YooKassaClient(shop, key) : null;
    // автоплатежи магазину включает ЮKassa по заявке — до этого карту не сохраняем
    this.autopayAllowed = String(config.get('YOOKASSA_AUTOPAY') ?? 'off') === 'on';
    // Чек 54-ФЗ: НДС по умолчанию «без НДС» (1 — ИП на УСН), система налогообложения —
    // только если в магазине их несколько. Выключить чеки — YOOKASSA_RECEIPTS=off.
    this.receipts = String(config.get('YOOKASSA_RECEIPTS') ?? 'on') !== 'off';
    this.vatCode = Number(config.get('YOOKASSA_VAT_CODE') ?? 1) || 1;
    const tax = Number(config.get('YOOKASSA_TAX_SYSTEM') ?? 0);
    this.taxSystem = tax > 0 ? tax : null;
    /*
      Оплата выключена целиком (07.12, английская версия web.qevo.app до подключения Stripe):
      все пространства бесплатны без срока — ни пробного периода, ни «только чтения»,
      ни писем об оплате, ни лимитов пробного периода. ЮKassa при этом не создаётся.
    */
    this.disabled = String(config.get('BILLING_DISABLED') ?? '').trim().toLowerCase() === 'true';
    if (this.disabled) this.kassa = null;
  }

  /** Оплата выключена переменной BILLING_DISABLED — всё бесплатно. */
  readonly disabled: boolean;

  onModuleInit(): void {
    if (!runsBackground()) return; // фоновая работа — только в главном процессе (common/process-role)
    if (process.env.NODE_ENV === 'test') return;
    if (this.disabled) return; // оплата выключена — ни писем о сроках, ни автоплатежей
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private base(): string {
    return String(this.config.get('APP_BASE_URL') ?? 'https://app.qevo.one').replace(/\/+$/, '');
  }

  // ───────────── состояние ─────────────

  async state(tenantId: string, fresh = false): Promise<Effective> {
    const hit = this.cache.get(tenantId);
    if (!fresh && hit && Date.now() - hit.at < STATE_TTL_MS) return hit.eff;
    const row = this.disabled ? null : await this.repo.sub(tenantId);
    const eff = row ? effective(row, new Date(row.tenant_created_at), new Date(), row.is_platform)
      : { status: 'ACTIVE' as const, until: null, writable: true, complimentary: true };
    this.cache.set(tenantId, { at: Date.now(), eff });
    if (this.cache.size > 5000) this.cache.clear();
    return eff;
  }

  private forget(tenantId: string) {
    this.cache.delete(tenantId);
  }

  /** Экран «Тариф и оплата». */
  async view(tenantId: string) {
    // пригласили шестого и сразу открыли «Тариф» — не ждать фонового прохода
    await this.checkTeamBonus(tenantId).catch(() => undefined);
    const [row, plans, payments, members] = await Promise.all([
      this.repo.sub(tenantId), this.repo.plans(), this.repo.payments(tenantId), this.repo.membersCount(tenantId),
    ]);
    const eff = await this.state(tenantId, true);
    const plan = row?.plan_code ? plans.find((p) => p.code === row.plan_code) ?? null : null;
    // ближайшее продление пойдёт по новой цене — сказать на экране, не только письмом
    const move = row && eff.status === 'ACTIVE' && !eff.complimentary && eff.until
      ? moveFor(row, eff.until, await this.repo.activeMoves()) : null;
    const months = row?.period_months || 1;
    const company = eff.complimentary || !this.companies || !(await this.companies.activeFor(tenantId)) ? null : await this.companies.stats(tenantId);
    const team = eff.complimentary ? null : await this.teamBonusOut(tenantId);
    return {
      priceChange: move && eff.until ? {
        at: eff.until, price: movePrice(move, months),
        // письмо ещё не ушло за 14 дней — это продление пройдёт по прежней цене, новая — со следующего
        nextPeriod: !moveReady(row?.notified?.[moveKey(move.id)], eff.until),
      } : null,
      status: eff.status,
      until: eff.until,
      writable: eff.writable,
      complimentary: eff.complimentary,
      plan: plan ? this.planOut(plan) : null,
      period: (row?.period_months ?? 1) === 12 ? 'year' as const : 'month' as const,
      months,
      /** #5000: за сколько пользователей оплачен текущий период (null — за состав на момент оплаты). */
      seats: row?.seats ?? null,
      lockedPrice: row?.price_rub != null ? Number(row.price_rub) : null,
      autopay: !!row?.autopay && !!row?.payment_method_id,
      autopayAvailable: this.autopayAllowed,
      members,
      plans: plans.map((p) => this.planOut(p)),
      /** #5039: скидка клиенту партнёра — строкой на экране оплаты. */
      partnerDiscount: this.partners ? await this.partners.discountFor(tenantId) : null,
      payments: payments.map((p) => ({
        id: p.id, plan: p.plan_code, amount: Number(p.amount_rub), status: p.status, kind: p.kind, months: p.period_months, test: p.is_test,
        discount: (p as { discount_rub?: string | null }).discount_rub != null ? Number((p as { discount_rub?: string | null }).discount_rub) : null,
        before: (p as { amount_before_rub?: string | null }).amount_before_rub != null ? Number((p as { amount_before_rub?: string | null }).amount_before_rub) : null,
        createdAt: p.created_at, paidAt: p.paid_at, periodEnd: p.period_end,
      })),
      configured: !!this.kassa,
      /** Оплата на сервере выключена (web.qevo.app до выбора сервиса): всё открыто, цены — для сведения. */
      paymentsOff: this.disabled,
      testMode: this.kassa?.testMode ?? false,
      trial: this.trialOut(row, eff),
      // #5755 п. 8: после запуска от прежней акции остаётся только уже начисленный месяц
      teamBonus: company && !team?.grantedAt ? null : team,
      companyBonus: company,
    };
  }

  // ───────────── «Пригласить команду · +1 мес» ─────────────

  private async teamBonusOut(tenantId: string) {
    const [invited, mark] = await Promise.all([this.repo.invitedCount(tenantId), this.repo.teamBonusOf(tenantId)]);
    // #5195: «Ещё не засчитаны» — только пока бонус не получен
    const pending = mark?.team_bonus_at ? { names: [], total: 0 } : await this.repo.teamBonusPending(tenantId);
    return {
      need: TEAM_BONUS_INVITES, months: TEAM_BONUS_MONTHS, invited,
      grantedAt: mark?.team_bonus_at ?? null, until: mark?.team_bonus_until ?? null, paid: !!mark?.paid,
      pending: pending.names, pendingTotal: pending.total,
    };
  }

  /** Набрали команду — начислить месяц и написать владельцам. Повторно ничего не делает. */
  async checkTeamBonus(tenantId: string): Promise<boolean> {
    // #5755 п. 8: с запуска акции про другие компании новых начислений за коллег нет
    if (await this.companies?.activeFor(tenantId)) return false;
    if ((await this.repo.invitedCount(tenantId)) < TEAM_BONUS_INVITES) return false;
    // #5194 п. 5: «было до» — срок до начисления
    const before = (await this.state(tenantId, true).catch(() => null))?.until ?? null;
    const grant = await this.repo.grantTeamBonus(tenantId, TEAM_BONUS_MONTHS, TRIAL_DAYS);
    if (!grant) return false;
    const { until } = grant;
    this.forget(tenantId);
    this.log.log(`бонус за команду: пространство ${tenantId}, до ${until.toISOString().slice(0, 10)}`);
    // письмо, а из него — строка во «Входящих» с переходом в «Тариф и оплата»; владельцу и руководителю
    const letter = teamBonusLetter(until, before, `${this.base()}/settings/billing`, grant.paid);
    for (const o of await this.repo.ownersAndManagers(tenantId)) {
      await this.repo.enqueueMail({
        tenantId, userId: o.id, to: o.email, ...letter, eventKey: 'billing.team_bonus', dedupKey: `billing:${tenantId}:${o.id}:team_bonus:${tenantId}`,
      }).catch(() => undefined);
    }
    return true;
  }

  /**
   * #5755: приведённая компания оплатила — пригласившему +1 месяц, владельцу и руководителям
   * письмо и строка во «Входящих». Повторно за ту же компанию ничего не делает.
   */
  async settleCompanies(companyId: string | null = null): Promise<number> {
    if (!this.companies) return 0;
    const done = await this.companies.settle(companyId, TRIAL_DAYS);
    for (const g of done) {
      this.forget(g.referrerId);
      this.log.log(`месяц за компанию ${g.companyId}: пространству ${g.referrerId}, до ${g.until.toISOString().slice(0, 10)}`);
      const letter = companyBonusLetter(g.until, g.before, `${this.base()}/settings/billing`, g.paid);
      for (const o of await this.repo.ownersAndManagers(g.referrerId)) {
        await this.repo.enqueueMail({
          tenantId: g.referrerId, userId: o.id, to: o.email, ...letter, eventKey: 'billing.company_bonus', dedupKey: `billing:${g.referrerId}:${o.id}:company_bonus:${g.companyId}`,
        }).catch(() => undefined);
      }
    }
    return done.length;
  }

  /**
   * Пробный период (#4778): 14 дней сразу, бонуса «+7 за Telegram-бота» больше нет.
   * Только для пространств по новой схеме (есть начало пробного).
   */
  private trialOut(row: TenantSubRow | null, eff: Effective) {
    if (eff.status !== 'TRIAL' || !row?.trial_started_at) return null;
    return { baseDays: TRIAL_DAYS, until: eff.until };
  }

  private planOut(p: PlanRow) {
    const usd = serverIsEn() && !!p.per_member;
    return {
      code: p.code, title: p.title,
      price: usd ? USD_PRICE.month : Number(p.price_rub),
      priceYear: usd ? USD_PRICE.year : p.price_year_rub == null ? null : Number(p.price_year_rub),
      maxMembers: p.max_members, description: p.description, perMember: !!p.per_member,
    };
  }

  // ───────────── оплата ─────────────

  /** Начать оплату: платёж в ЮKassa и ссылка на её страницу. Только владелец (проверяет контроллер). */
  private readonly receipts: boolean;
  private readonly vatCode: number;
  private readonly taxSystem: number | null;

  /** Чек 54-ФЗ к платежу: покупатель — почта плательщика (или первого владельца). */
  private async receiptFor(tenantId: string, userId: string | null, description: string, amount: string): Promise<Receipt | undefined> {
    if (!this.receipts) return undefined;
    const owners = await this.repo.owners(tenantId);
    const email = (owners.find((o) => String(o.id) === String(userId)) ?? owners[0])?.email;
    if (!email) return undefined;
    return {
      customer: { email },
      items: [{
        description: description.slice(0, 128), quantity: '1.00', amount: { value: amount, currency: 'RUB' },
        vat_code: this.vatCode, payment_mode: 'full_payment', payment_subject: 'service',
      }],
      ...(this.taxSystem ? { tax_system_code: this.taxSystem } : {}),
    };
  }

  async checkout(tenantId: string, userId: string, planCode: string, period: 'month' | 'year' = 'month', monthsWanted?: number, seatsWanted?: number): Promise<{ confirmationUrl: string; paymentId: string }> {
    if (!this.kassa) throw AppException.validation('Оплата ещё не подключена — напишите в поддержку');
    const plan = await this.repo.plan(planCode);
    if (!plan || !plan.is_active) throw AppException.validation('Такого тарифа нет');
    // 19.11.2026: срок — любое число месяцев 1–12; суммы складываются, скидка — только за год
    const months = monthsWanted ? Math.min(12, Math.max(1, Math.round(monthsWanted))) : period === 'year' ? 12 : 1;
    const members = await this.repo.membersCount(tenantId);
    // ТЗ 10.11: тариф «QEVO» — цена за пользователя, сумма = цена × сотрудники (не меньше одного)
    const unit = periodPrice(Number(plan.price_rub), plan.price_year_rub == null ? null : Number(plan.price_year_rub), months);
    /*
      #5000: число пользователей выбирают сами — не меньше, чем сейчас в команде (вместе с
      владельцем), больше — можно: места для тех, кого ещё пригласят.
    */
    const seats = plan.per_member ? Math.min(1000, Math.max(Math.max(1, members), Math.round(seatsWanted ?? 0))) : null;
    const full = String(plan.per_member ? unit * (seats ?? 1) : unit);
    // #5039: клиенту партнёра — 5 % 12 месяцев с первой оплаты; в платеже — до скидки и скидка
    const partner = this.partners ? await this.partners.price(tenantId, amountValue(full)) : { amount: full, before: null, discount: null, code: null };
    const price = partner.amount;
    if (plan.max_members !== null && members > plan.max_members) {
      throw AppException.validation(`В компании ${members} сотрудников, а тариф «${plan.title}» — до ${plan.max_members}. Выберите тариф побольше`);
    }
    const sub = await this.repo.sub(tenantId);
    const id = await this.repo.createPayment({
      tenantId, planCode, amountRub: price, kind: 'checkout', createdBy: userId, periodMonths: months, planVersion: plan.version, seats,
      beforeRub: partner.before, discountRub: partner.discount, partnerCode: partner.code,
    });
    let pay: ProviderPayment;
    const who = seats ? `, ${seats} ${seats % 10 === 1 && seats % 100 !== 11 ? 'пользователь' : seats % 10 >= 2 && seats % 10 <= 4 && (seats % 100 < 10 || seats % 100 >= 20) ? 'пользователя' : 'пользователей'}` : '';
    const description = `QEVO, тариф «${plan.title}», ${periodLabel(months)}${who} — ${sub?.tenant_name ?? 'компания'}`;
    try {
      pay = await this.kassa.createRedirect({
        amount: amountValue(price),
        description,
        receipt: await this.receiptFor(tenantId, userId, `Подписка QEVO, тариф «${plan.title}», ${periodLabel(months)}${who}`, amountValue(price)),
        returnUrl: `${this.base()}/settings/billing?paid=${id}`,
        metadata: { tenant_id: tenantId, plan: planCode, payment: id, months: String(months) },
        savePaymentMethod: this.autopayAllowed,
        idempotenceKey: `qevo-pay-${id}`,
      });
    } catch (e) {
      await this.repo.markCanceled(id, (e as Error).message);
      this.log.warn(`оплата не создана: ${(e as Error).message}`);
      throw AppException.validation(e instanceof YooKassaError ? `ЮKassa: ${e.message}` : 'ЮKassa не ответила, попробуйте через минуту');
    }
    await this.repo.attachProviderId(id, pay.id);
    const url = pay.confirmation?.confirmation_url;
    if (!url) throw AppException.validation('ЮKassa не вернула страницу оплаты');
    return { confirmationUrl: url, paymentId: id };
  }

  /**
   * Уведомление ЮKassa. Содержимому не верим: берём id и спрашиваем платёж у ЮKassa.
   * Возвращает, что сделали — для журнала и тестов.
   */
  async webhook(body: { event?: string; object?: { id?: string } }): Promise<string> {
    const event = String(body?.event ?? '');
    const providerId = String(body?.object?.id ?? '');
    if (!event || !providerId) return 'ignored';
    const rec = await this.repo.recordWebhook(`${event}:${providerId}`, event, body);
    if (!rec) return 'duplicate';
    try {
      const result = await this.sync(providerId);
      await this.repo.webhookDone(rec, null);
      return result;
    } catch (e) {
      await this.repo.webhookDone(rec, (e as Error).message.slice(0, 500));
      throw e;
    }
  }

  /** Сверить платёж с ЮKassa и применить его исход (общий путь уведомления и возврата со страницы оплаты). */
  async sync(providerId: string): Promise<string> {
    if (!this.kassa) return 'not_configured';
    const local = await this.repo.paymentByProvider(providerId);
    if (!local) return 'unknown_payment';
    const pay = await this.kassa.get(providerId);
    if (pay.status === 'succeeded' && pay.paid) {
      const sub = await this.repo.sub(local.tenant_id);
      // Тестовый магазин ЮKassa продлевает только тестовые компании (§12): проверка
      // оплаты на проде не должна дарить настоящей компании оплаченный месяц.
      if (pay.test && !sub?.is_test) {
        await this.repo.markTestIgnored(local.id);
        this.log.warn(`тестовый платёж ${providerId} у настоящей компании ${local.tenant_id} — подписку не продлеваем`);
        return 'test_ignored';
      }
      const periodEnd = extendPeriod(sub?.current_period_end ? new Date(sub.current_period_end) : null, new Date(), local.period_months || 1);
      const saved = pay.payment_method?.saved ? pay.payment_method.id : null;
      const applied = await this.repo.applySucceeded({
        paymentId: local.id, tenantId: local.tenant_id, planCode: local.plan_code, periodEnd, paymentMethodId: saved, isTest: !!pay.test,
      });
      this.forget(local.tenant_id);
      if (applied) {
        this.log.log(`оплата ${providerId}: компания ${local.tenant_id}, до ${periodEnd.toISOString().slice(0, 10)}`);
        await this.notify(local.tenant_id, 'paid', periodEnd, `paid:${local.id}`);
        await this.settleCompanies(String(local.tenant_id)).catch((e) => this.log.warn(`месяц за компанию ${local.tenant_id}: ${(e as Error).message}`));
        if (!pay.test) emitLeadPaid({ tenantId: String(local.tenant_id) }); // #5268: карточка лида → «Оплатил»
      }
      return applied ? 'succeeded' : 'already';
    }
    if (pay.status === 'canceled') {
      await this.repo.markCanceled(local.id, pay.cancellation_details?.reason ?? null);
      if (local.kind === 'autopay') await this.notify(local.tenant_id, 'autopay_failed', null, `autopay_failed:${local.id}`);
      return 'canceled';
    }
    return pay.status;
  }

  /**
   * #5001: отменить неоплаченный счёт, чтобы выставить новый. Сначала сверяемся с ЮKassa:
   * если деньги уже прошли — платёж засчитывается, а не отменяется.
   */
  async cancelPending(tenantId: string, localPaymentId: string) {
    const rows = await this.repo.payments(tenantId, 50);
    const p = rows.find((r) => r.id === String(localPaymentId));
    if (!p) throw AppException.notFound('Платёж не найден');
    if (p.status === 'pending' && p.provider_payment_id) {
      const st = await this.sync(p.provider_payment_id).catch(() => 'pending');
      if (st === 'succeeded' || st === 'already') throw AppException.conflict('Этот платёж уже оплачен — подписка продлена');
    }
    await this.repo.cancelByOwner(tenantId, String(localPaymentId));
    this.forget(tenantId);
    return this.view(tenantId);
  }

  /** Человек вернулся со страницы оплаты — не ждём уведомления, сверяем сразу. */
  async afterReturn(tenantId: string, localPaymentId: string): Promise<{ status: string }> {
    const rows = await this.repo.payments(tenantId, 50);
    const p = rows.find((r) => r.id === String(localPaymentId));
    if (!p?.provider_payment_id) throw AppException.notFound('Платёж не найден');
    if (p.status !== 'pending') return { status: p.status };
    return { status: await this.sync(p.provider_payment_id) };
  }

  async setAutopay(tenantId: string, on: boolean) {
    await this.repo.setAutopay(tenantId, on);
    return this.view(tenantId);
  }

  /** Добавить человека можно? Пробный и «вечный» — без ограничения, оплаченный — по тарифу. */
  async assertSeat(tenantId: string, adding = 1): Promise<void> {
    const eff = await this.state(tenantId);
    if (eff.complimentary || eff.status === 'TRIAL') return;
    const row = await this.repo.sub(tenantId);
    const plan = row?.plan_code ? await this.repo.plan(row.plan_code) : null;
    if (!plan || plan.max_members === null) return;
    const members = await this.repo.membersCount(tenantId);
    if (members + adding > plan.max_members) {
      throw AppException.validation(`Тариф «${plan.title}» — до ${plan.max_members} сотрудников, сейчас ${members}. Смените тариф в «Настройки → Тариф и оплата»`);
    }
  }

  // ───────────── фоновая проверка сроков ─────────────

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try { await this.sweep(new Date()); } catch (e) { this.log.warn(`проход: ${(e as Error).message}`); } finally { this.busy = false; }
  }

  /** Сказать владельцам о сроках, продлить автоплатежом, записать статусы. `now` — для тестов. */
  async sweep(now: Date): Promise<number> {
    let acted = 0;
    const moves = await this.repo.activeMoves();
    // Перевод на новую цену касается ближайшего продления — письмо один раз на перевод,
    // сразу, а не за 4 дня: новую цену списываем, только если письмо ушло за 14 дней.
    if (moves.length) {
      for (const row of await this.repo.paidOn([...new Set(moves.map((m) => m.plan_code))])) {
        const eff = effective(row, new Date(row.tenant_created_at), now, row.is_platform);
        const move = eff.status === 'ACTIVE' && !eff.complimentary && eff.until ? moveFor(row, eff.until, moves) : null;
        if (!move || !eff.until || row.notified?.[moveKey(move.id)]) continue;
        await this.notifyMove(row, move, eff.until);
        await this.repo.markNotified(row.tenant_id, moveKey(move.id));
        acted += 1;
      }
    }
    // «+1 мес за команду»: тем, кто набрал 6 приглашённых с прошлого прохода
    for (const id of await this.repo.teamBonusCandidates(TEAM_BONUS_INVITES)) {
      if (await this.checkTeamBonus(id).catch((e) => { this.log.warn(`бонус за команду ${id}: ${(e as Error).message}`); return false; })) acted += 1;
    }
    acted += await this.settleCompanies().catch((e) => { this.log.warn(`месяц за компании: ${(e as Error).message}`); return 0; });
    for (const row of await this.repo.watchList()) {
      const eff = effective(row, new Date(row.tenant_created_at), now, row.is_platform);
      const stored = eff.status === 'GRACE' ? 'PAST_DUE' : eff.status;
      if (row.status !== stored) await this.repo.setStatus(row.tenant_id, stored);
      if (eff.status === 'ACTIVE' && row.autopay && row.payment_method_id && eff.until
        && eff.until.getTime() - now.getTime() < 86_400_000) {
        await this.renew(row, eff.until, moves).catch((e) => this.log.warn(`автопродление ${row.tenant_id}: ${(e as Error).message}`));
      }
      // ключ периода: новый оплаченный период — уведомления о нём заново
      const periodKey = new Date(row.current_period_end ?? row.trial_ends_at ?? row.tenant_created_at).toISOString().slice(0, 10);
      const due = noticeDue(eff, row.notified ?? {}, now, periodKey, trialLettersOn(), { never: !row.current_period_end, entered: row.entered !== false });
      if (due) {
        await this.notify(row.tenant_id, due.split(':')[0], eff.until, due);
        await this.repo.markNotified(row.tenant_id, due);
        acted += 1;
      }
      this.forget(row.tenant_id);
    }
    return acted;
  }

  private async renew(row: TenantSubRow, periodEnd: Date, moves: PriceMove[]): Promise<void> {
    if (!this.kassa || !row.plan_code || !row.payment_method_id) return;
    const plan = await this.repo.plan(row.plan_code);
    if (!plan) return;
    // Продление — по цене и периоду, за которые платили (§5.4): новый прайс действующую
    // подписку молча не меняет. Перевод на новую цену — решением владельца платформы
    // (0225), и только если письмо о нём ушло не позже чем за 14 дней до списания.
    const months = row.period_months || 1;
    const move = moveFor(row, periodEnd, moves);
    const moved = move && moveReady(row.notified?.[moveKey(move.id)], periodEnd) ? move : null;
    const full = moved ? amountValue(movePrice(moved, months)) : row.price_rub ?? amountValue(periodPrice(Number(plan.price_rub), plan.price_year_rub == null ? null : Number(plan.price_year_rub), months));
    // #5039: продление тоже со скидкой партнёра, пока не прошло 12 месяцев с первой оплаты
    const partner = this.partners ? await this.partners.price(row.tenant_id, amountValue(full)) : { amount: full, before: null, discount: null, code: null };
    const price = partner.amount;
    const key = `qevo-renew-${row.tenant_id}-${periodEnd.toISOString().slice(0, 10)}`;
    const id = await this.repo.createPayment({
      tenantId: row.tenant_id, planCode: plan.code, amountRub: price, kind: 'autopay', createdBy: null,
      periodMonths: months, planVersion: moved ? moved.to_version : row.plan_version,
      beforeRub: partner.before, discountRub: partner.discount, partnerCode: partner.code,
    });
    const pay = await this.kassa.createRecurring({
      amount: amountValue(price), paymentMethodId: row.payment_method_id,
      receipt: await this.receiptFor(row.tenant_id, null, `Подписка QEVO, тариф «${plan.title}», продление на ${periodLabel(months)}`, amountValue(price)),
      description: `QEVO, тариф «${plan.title}», продление на ${periodLabel(months)}`,
      metadata: { tenant_id: row.tenant_id, plan: plan.code, payment: id }, idempotenceKey: key,
    });
    await this.repo.attachProviderId(id, pay.id);
    await this.sync(pay.id);
  }

  /** Письмо владельцам о переводе на новую цену. */
  private async notifyMove(row: TenantSubRow, move: PriceMove, at: Date): Promise<void> {
    const plan = await this.repo.plan(move.plan_code);
    const months = row.period_months || 1;
    const letter = priceMoveLetter({
      planTitle: plan?.title ?? move.plan_code, oldPrice: row.price_rub != null ? Number(row.price_rub) : null,
      newPrice: movePrice(move, months), months, at,
    }, `${this.base()}/settings/billing`);
    for (const o of await this.repo.owners(row.tenant_id)) {
      await this.repo.enqueueMail({
        tenantId: row.tenant_id, userId: o.id, to: o.email, ...letter, eventKey: 'billing.price_move',
        dedupKey: `billing:${row.tenant_id}:${o.id}:${moveKey(move.id)}`,
      }).catch(() => undefined);
    }
  }

  /** Письмо (и копия в центр/Telegram) всем владельцам компании. */
  private async notify(tenantId: string, kind: string, until: Date | null, dedup: string): Promise<void> {
    // #5670: «Your Qevo plan hasn't been paid for yet» — до «только чтения», остальные виды переводит сборка
    const letter = serverIsEn() && kind === 'grace' && until ? enUnpaid(null, until) : billingLetter(kind, until, `${this.base()}/settings/billing`);
    if (!letter) return;
    for (const o of await this.repo.owners(tenantId)) {
      await this.repo.enqueueMail({
        tenantId, userId: o.id, to: o.email, ...letter, eventKey: `billing.${kind}`, dedupKey: `billing:${tenantId}:${o.id}:${dedup}`,
      }).catch(() => undefined);
    }
  }

  // ───────────── вендор ─────────────

  plansAll() {
    return this.repo.plans(false);
  }

  planVersions(code: string) {
    return this.repo.planVersions(code);
  }

  priceMoves(code: string) {
    return this.repo.moves(code);
  }

  /**
   * Перевести оплаченные подписки тарифа на его ТЕКУЩУЮ версию с даты продления
   * applyFrom (§5.4). Цены фиксируются в переводе: следующая правка тарифа его не меняет.
   */
  async createPriceMove(code: string, applyFrom: string, note: string | null, by: string) {
    const plan = await this.repo.plan(code);
    if (!plan) throw AppException.notFound('Тариф не найден');
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10); // день по Москве
    if (!/^\d{4}-\d{2}-\d{2}$/.test(applyFrom) || applyFrom < today) throw AppException.validation('Дата перевода — сегодня или позже');
    const live = (await this.repo.activeMoves()).find((m) => m.plan_code === code && m.to_version === plan.version);
    if (live) throw AppException.conflict('На эту версию тарифа перевод уже назначен — отмените его, чтобы назначить заново');
    const id = await this.repo.createMove({
      planCode: code, toVersion: plan.version, priceMonth: plan.price_rub, priceYear: plan.price_year_rub, applyFrom, note, by,
    });
    // письма — сразу, не ждать часового прохода: от них считаются 14 дней
    void this.sweep(new Date()).catch((e) => this.log.warn(`письма о новой цене: ${(e as Error).message}`));
    return { id, toVersion: plan.version };
  }

  cancelPriceMove(id: string, by: string) {
    return this.repo.cancelMove(id, by);
  }

  async savePlan(p: {
    code: string; title: string; priceRub: number; priceYearRub?: number | null; maxMembers: number | null;
    description: string; sortOrder: number; isActive: boolean; changedBy?: string | null;
  }) {
    await this.repo.upsertPlan(p);
    return this.repo.plans(false);
  }

  /** #5671: владелец платформы даёт компании новые 14 дней. Письма о конце считаются от новой даты сами. */
  async grantTrial(tenantId: string): Promise<{ from: Date; to: Date }> {
    const row = await this.repo.sub(tenantId);
    if (!row) throw AppException.notFound('Компания не найдена');
    const now = new Date();
    const block = trialGrantBlock(row, now, row.is_platform);
    if (block) throw AppException.conflict(block);
    const from = row.trial_ends_at ? new Date(row.trial_ends_at) : new Date(new Date(row.tenant_created_at).getTime() + TRIAL_DAYS * 86_400_000);
    const to = trialGrantEnd(from, now);
    await this.repo.setTrialEnd(tenantId, to);
    this.forget(tenantId);
    return { from, to };
  }

  async setByVendor(tenantId: string, p: { complimentary?: boolean; periodEnd?: Date | null; planCode?: string | null; trialEndsAt?: Date | null }) {
    await this.repo.setByVendor(tenantId, p);
    this.forget(tenantId);
    return this.view(tenantId);
  }
}
