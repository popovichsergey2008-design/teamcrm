import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import type { Request } from 'express';
import { Public } from '../../common/auth/decorators';
import { AppException } from '../../common/http/app-exception';
import { CurrentPc, PcAuth, PcGuard, PcNeed, PcStepUp } from './pc.guard';
import { PcAuthService } from './pc-auth.service';
import { PcRepository } from './pc.repository';
import { PcStatsService } from './pc-stats.service';
import { TrialRepeatService } from './trial-repeat.service';
import { PcDevService } from './pc-dev.service';
import { PcSupportService } from './pc-support.service';
import { SharedSecretsService } from '../shared-secrets/shared-secrets.service';
import { PC_APPS, PC_ROLES, PERIODS, PeriodKey, periodOf, safeTz } from './pc-rules';
import { AiGuardService } from '../ai/ai-guard.service';
import { AiSpendService } from '../ai/ai-spend.service';
import { MONEY_PROVIDERS, MoneyProvider } from '../ai/ai-spend-rules';
import { AiSettingsService } from '../ai/ai-settings.service';
import { AppErrorsService } from '../app-errors/app-errors.service';
import { BillingService } from '../billing/billing.service';
import { CompanyReferralService } from '../billing/company-referral.service';
import { normalizeGuard } from '../ai/ai-guard';
import { PartnersService } from '../partners/partners.service';

class RegisterDto {
  @IsString() @MaxLength(255) email!: string;
  @IsString() @MaxLength(120) name!: string;
  @IsString() @MaxLength(128) password!: string;
  @IsIn(PC_APPS as unknown as string[]) role!: string;
}
class LoginDto {
  @IsString() @MaxLength(255) email!: string;
  @IsString() @MaxLength(128) password!: string;
  @IsIn(PC_APPS as unknown as string[]) app!: string;
  @IsOptional() @IsString() @MaxLength(16) code?: string;
}
class SetupDto {
  @IsString() @MaxLength(2048) token!: string;
  @IsOptional() @IsString() @MaxLength(16) code?: string;
}
class RefreshDto {
  @IsString() @MaxLength(256) refreshToken!: string;
  @IsOptional() @IsIn(PC_APPS as unknown as string[]) app?: string;
}
class StaffDto {
  @IsIn(['pending', 'active', 'blocked']) status!: string;
  @IsArray() @ArrayMaxSize(4) @IsIn(PC_ROLES as unknown as string[], { each: true }) roles!: string[];
}
class TestDto { @IsBoolean() isTest!: boolean }
/** #5478: свой лимит токенов ИИ в месяц; null — общий лимит сервера. */
class AiLimitDto { @IsOptional() @Type(() => Number) @IsInt() @Min(100_000) @Max(1_000_000_000) tokens?: number | null }
class NoticeDto {
  @IsString() @MaxLength(400) text!: string;
  @Type(() => Number) @IsInt() @Min(5) @Max(7 * 24 * 60) minutes!: number;
  @IsIn(['info', 'warn']) level!: 'info' | 'warn';
}

class AiGuardDto {
  @IsBoolean() allOff!: boolean;
  @IsOptional() @IsString() @MaxLength(300) allReason?: string;
  @IsBoolean() sharedOff!: boolean;
  @IsOptional() @IsString() @MaxLength(300) sharedReason?: string;
  @IsOptional() @Type(() => Number) @Min(0) @Max(1_000_000) monthlyBudgetUsd?: number | null;
}

class SpendDto {
  @IsOptional() @Type(() => Number) @Min(0) @Max(10_000) checksDailyUsd?: number;
  /** Остаток на счёте поставщика: { openai: 12.5 }; null — убрать. */
  @IsOptional() @IsObject() balances?: Record<string, number | null>;
}

class PlanDto {
  @IsString() @Matches(/^[a-z0-9_-]{2,32}$/) code!: string;
  @IsString() @MaxLength(80) title!: string;
  @Type(() => Number) @IsNumber() @Min(1) @Max(10_000_000) priceRub!: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(100_000_000) priceYearRub?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) maxMembers?: number | null;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
  @IsBoolean() isActive!: boolean;
}

class SecretDto {
  @IsString() @Matches(/^[A-Z][A-Z0-9_]{2,63}$/) name!: string;
  // значение не попадает ни в ответ, ни в журнал; длина — чтобы не принять мусор
  @IsString() @MaxLength(500) value!: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) expiresAt?: string;
}
class ReasonDto { @IsString() @MaxLength(300) reason!: string }
class StepUpDto { @IsString() @MaxLength(16) code!: string }

class MoveDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) applyFrom!: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class ErrorStatusDto {
  @IsIn(['new', 'fixed', 'ignored']) status!: 'new' | 'fixed' | 'ignored';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(64) version?: string;
}

const meta = (req: Request) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });

/** #5039: новый партнёрский код. */
class PartnerDto {
  @IsString() @MaxLength(80) @Matches(/^[A-Za-z0-9_-]{1,80}$/, { message: 'Код: латиница, цифры, «_» и «-»' }) code!: string;
  @IsString() @MaxLength(160) name!: string;
}
class PartnerActiveDto { @IsBoolean() active!: boolean }
/** #5497: null — снять отметку. */
class OnDto { @IsBoolean() on!: boolean }
class LettersStopDto { @IsOptional() @IsIn(['replied', 'no_write']) stop?: 'replied' | 'no_write' | null }

/**
 * Вход в консоли платформы. @Public — только для guard'а CRM: у консоли своя проверка,
 * и токен CRM здесь ничего не открывает.
 */
@Public()
@Controller('pc/auth')
export class PcAuthController {
  constructor(private readonly auth: PcAuthService) {}

  @Post('register') @HttpCode(200)
  register(@Body() dto: RegisterDto, @Req() req: Request) { return this.auth.register(dto, meta(req)); }

  @Post('login') @HttpCode(200)
  login(@Body() dto: LoginDto, @Req() req: Request) { return this.auth.login(dto, meta(req)); }

  @Post('mfa/setup') @HttpCode(200)
  mfaSetup(@Body() dto: SetupDto) { return this.auth.mfaSetup(dto.token); }

  @Post('mfa/enable') @HttpCode(200)
  mfaEnable(@Body() dto: SetupDto, @Req() req: Request) { return this.auth.mfaEnable(dto.token, dto.code ?? '', meta(req)); }

  @Post('refresh') @HttpCode(200)
  refresh(@Body() dto: RefreshDto) { return this.auth.refresh(dto.refreshToken, dto.app ?? ''); }

  @Post('logout') @HttpCode(200)
  async logout(@Body() dto: RefreshDto) { await this.auth.logout(dto.refreshToken); return { ok: true }; }
}

@Public()
@UseGuards(PcGuard)
@Controller('pc')
export class PcController {
  constructor(
    private readonly auth: PcAuthService,
    private readonly repo: PcRepository,
    private readonly stats: PcStatsService,
    private readonly dev: PcDevService,
    private readonly aiGuard: AiGuardService,
    private readonly errors: AppErrorsService,
    private readonly billing: BillingService,
    private readonly support: PcSupportService,
    private readonly secretsSvc: SharedSecretsService,
    private readonly partners: PartnersService,
    private readonly companies: CompanyReferralService,
    private readonly aiSettings: AiSettingsService,
    private readonly spend: AiSpendService,
    private readonly repeats: TrialRepeatService,
  ) {}

  @Get('me') @PcNeed('any')
  me(@CurrentPc() pc: PcAuth) { return this.auth.me(pc); }

  /** Повторное подтверждение кодом (§3): дальше 10 минут чувствительные действия без кода. */
  @Post('stepup') @PcNeed('any') @HttpCode(200)
  async stepUp(@CurrentPc() pc: PcAuth, @Body() dto: StepUpDto) {
    await this.auth.stepUp(pc.accountId, pc.sessionId, dto.code);
    return { ok: true, minutes: 10 };
  }

  // ── Консоль владельца ──
  @Get('owner/overview') @PcNeed('owner.view')
  overview(@Query('period') period?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('tz') tz?: string) {
    const key = (PERIODS as string[]).includes(period ?? '') ? (period as PeriodKey) : 'month';
    const zone = safeTz(tz);
    let p;
    try { p = periodOf(key, zone, new Date(), { from, to }); } catch { throw AppException.validation('Проверьте даты периода'); }
    return this.stats.overview(p, zone);
  }

  /** Метрики ТЗ #4807, раздел 10: «до» и «после» выкладки доски и меню (по умолчанию 09.11.2026). */
  @Get('owner/product') @PcNeed('owner.view')
  product(@Query('release') release?: string) {
    const r = release && /^\d{4}-\d{2}-\d{2}$/.test(release) ? release : '2026-11-09';
    return this.stats.productMetrics(r);
  }

  @Get('owner/tenants') @PcNeed('owner.view')
  tenants() { return this.stats.tenants(); }

  /** #5687: у каких пространств пробный, возможно, повторный и что совпало (без данных клиентов). */
  @Get('owner/repeats') @PcNeed('owner.view')
  trialRepeats() { return this.repeats.all(); }

  @Post('owner/tenants/:id/repeat/:other/dismiss') @PcNeed('owner.manage') @HttpCode(200)
  async dismissRepeat(@CurrentPc() pc: PcAuth, @Param('id', ParseIntPipe) id: number, @Param('other', ParseIntPipe) other: number, @Req() req: Request) {
    if (!(await this.repeats.dismiss(String(id), String(other), pc.accountId))) throw AppException.notFound('Компания не найдена');
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'tenant.repeat_dismiss', target: String(id), meta: { other: String(other) }, ip: req.ip });
    return { ok: true };
  }

  @Post('owner/tenants/:id/test') @PcNeed('owner.manage') @HttpCode(200)
  async setTest(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: TestDto, @Req() req: Request) {
    if (!(await this.stats.setTest(id, dto.isTest))) throw AppException.notFound('Компания не найдена');
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'tenant.test', target: id, meta: { isTest: dto.isTest }, ip: req.ip });
    return { ok: true };
  }

  /** #5671: новые 14 дней пробного периода. */
  @Post('owner/tenants/:id/trial') @PcNeed('owner.manage') @HttpCode(200)
  async grantTrial(@CurrentPc() pc: PcAuth, @Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    const r = await this.billing.grantTrial(String(id));
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'tenant.trial', target: String(id), meta: r, ip: req.ip });
    return { trialEndsAt: r.to };
  }

  @Get('owner/ai-limit') @PcNeed('owner.view')
  async aiLimitDefault() {
    // #5483: и уведомления «лимит заканчивается» — кому и когда ушли
    return { tokens: this.aiSettings.defaultTokenLimit, alerts: await this.aiSettings.limitAlerts().catch(() => []) };
  }

  @Post('owner/tenants/:id/ai-limit') @PcNeed('owner.manage') @HttpCode(200)
  async setAiLimit(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: AiLimitDto, @Req() req: Request) {
    const tokens = dto.tokens ?? null;
    if (!(await this.aiSettings.setTokenLimit(id, tokens))) throw AppException.notFound('Компания не найдена');
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'tenant.ai_limit', target: id, meta: { tokens }, ip: req.ip });
    return { ok: true, tokens };
  }

  @Get('owner/staff') @PcNeed('staff.manage')
  staff() { return this.repo.staff(); }

  @Post('owner/staff/:id') @PcNeed('staff.manage') @PcStepUp() @HttpCode(200)
  async setStaff(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: StaffDto, @Req() req: Request) {
    const acc = await this.repo.byId(id);
    if (!acc) throw AppException.notFound('Сотрудник не найден');
    const roles = [...new Set(dto.roles)];
    const status = dto.status === 'pending' && roles.length ? 'active' : dto.status;
    const losesOwner = acc.status === 'active' && acc.roles.includes('owner') && (status !== 'active' || !roles.includes('owner'));
    // без владельца консоль некому будет открыть — последнего не снимаем
    if (losesOwner && (await this.repo.activeOwners()) <= 1) throw AppException.conflict('Это последний владелец платформы — сначала назначьте другого');
    await this.repo.setStaff(id, { status, roles }, pc.accountId);
    // отобранная роль или блокировка — сессии этих консолей заканчиваются сразу (§7)
    for (const app of acc.roles) if (status !== 'active' || !roles.includes(app)) await this.repo.revokeAll(id, app);
    // поддержка: без роли — служба заботы перестаёт слать обращения его служебному профилю
    await this.support.syncStaff(id, status === 'active' && roles.includes('support'));
    await this.repo.audit({
      accountId: pc.accountId, app: pc.app, action: 'staff.update', target: acc.email,
      meta: { from: { status: acc.status, roles: acc.roles }, to: { status, roles } }, ip: req.ip,
    });
    return { ok: true };
  }

  @Get('owner/audit') @PcNeed('owner.view')
  audit(@Query('limit') limit?: string) { return this.repo.auditList(Math.min(500, Math.max(1, Number(limit) || 200))); }

  @Get('owner/notice') @PcNeed('owner.view')
  notice() { return this.stats.notice(); }

  @Post('owner/notice') @PcNeed('owner.manage') @HttpCode(200)
  async setNotice(@CurrentPc() pc: PcAuth, @Body() dto: NoticeDto, @Req() req: Request) {
    const r = await this.stats.setNotice(dto.text, dto.minutes, dto.level);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'notice.set', meta: { text: dto.text.slice(0, 120), minutes: dto.minutes }, ip: req.ip });
    return r;
  }

  @Delete('owner/notice') @PcNeed('owner.manage')
  async clearNotice(@CurrentPc() pc: PcAuth, @Req() req: Request) {
    await this.stats.clearNotice();
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'notice.clear', ip: req.ip });
    return { ok: true };
  }

  // ── #5039: партнёры и регистрации (ТЗ сайта, п. 9 и 22) ──
  @Get('owner/partners') @PcNeed('owner.view')
  partnerList() { return this.partners.list(); }

  @Post('owner/partners') @PcNeed('owner.manage') @HttpCode(200)
  partnerCreate(@Body() dto: PartnerDto) { return this.partners.create(dto); }

  @Post('owner/partners/:code/active') @PcNeed('owner.manage') @HttpCode(200)
  partnerActive(@Param('code') code: string, @Body() dto: PartnerActiveDto) { return this.partners.setActive(code, dto.active); }

  /** #5175: регистрации по источникам за период. */
  @Get('owner/signup-sources') @PcNeed('owner.view')
  signupSources(@Query('from') from?: string, @Query('to') to?: string) {
    const d = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    return this.partners.sources(d(from), d(to));
  }

  /** #5301: путь регистраций по шагам — без почт (почты только в выгрузке «не дошли»). */
  @Get('owner/funnel') @PcNeed('owner.view')
  funnel(@Query('from') from?: string, @Query('to') to?: string) {
    const d = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    return this.partners.funnel(d(from), d(to));
  }

  /** #5497: отметка у человека — «Ответил» / «Не писать». */
  @Post('owner/funnel/:id/letters') @PcNeed('owner.manage') @HttpCode(200)
  async funnelLetters(@CurrentPc() pc: PcAuth, @Param('id', ParseIntPipe) id: number, @Body() dto: LettersStopDto, @Req() req: Request) {
    const r = await this.partners.setLettersStop(String(id), dto.stop ?? null);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'signup.letters', target: String(id), meta: { stop: dto.stop ?? null }, ip: req.ip });
    return r;
  }

  /** #5740: приглашение подключить Telegram — письмо и окно; включают, когда бот проверен. */
  @Get('owner/tg-invite') @PcNeed('owner.view')
  tgInvite() { return this.partners.tgInvite(); }

  @Post('owner/tg-invite') @PcNeed('owner.manage') @HttpCode(200)
  async setTgInvite(@CurrentPc() pc: PcAuth, @Body() dto: OnDto, @Req() req: Request) {
    const r = await this.partners.setTgInvite(dto.on);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'signup.tg_invite', target: String(dto.on), meta: { on: dto.on }, ip: req.ip });
    return r;
  }

  /** #5755: месяц за приведённую компанию вместо «6 коллег» — запуск одной кнопкой. */
  @Get('owner/company-referral') @PcNeed('owner.view')
  companyReferral() { return this.companies.console(); }

  @Post('owner/company-referral') @PcNeed('owner.manage') @HttpCode(200)
  async setCompanyReferral(@CurrentPc() pc: PcAuth, @Body() dto: OnDto, @Req() req: Request) {
    const r = await this.companies.setOn(dto.on);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'billing.company_referral', target: String(dto.on), meta: { on: dto.on }, ip: req.ip });
    return r;
  }

  /** Выгрузки CSV: строкой в ответе — консоль сохраняет её файлом. */
  @Get('owner/exports/:kind') @PcNeed('owner.view')
  async exportCsv(@Param('kind') kind: string, @Query('from') from?: string, @Query('to') to?: string, @Query('days') days?: string) {
    const d = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    const day = new Date().toISOString().slice(0, 10);
    if (kind === 'partner-payments') return { name: `qevo-partner-payments-${day}.csv`, csv: await this.partners.paymentsCsv(d(from), d(to)) };
    if (kind === 'partners') return { name: `qevo-partners-${day}.csv`, csv: await this.partners.partnersCsv() };
    if (kind === 'signups') return { name: `qevo-signups-${d(from) ?? 'all'}-${d(to) ?? day}.csv`, csv: await this.partners.signupsCsv(d(from), d(to)) };
    if (kind === 'sources') return { name: `qevo-sources-${d(from) ?? 'all'}-${d(to) ?? day}.csv`, csv: await this.partners.sourcesCsv(d(from), d(to)) };
    if (kind === 'stuck') return { name: `qevo-ne-doshli-${d(from) ?? 'all'}-${d(to) ?? day}.csv`, csv: await this.partners.stuckCsv(d(from), d(to)) };
    if (kind === 'offline-conversions') return { name: `qevo-offline-conversions-${day}.csv`, csv: await this.partners.offlineCsv(Number(days) || 1) };
    throw AppException.notFound('Такой выгрузки нет');
  }

  // ── Тарифы: месяц и год, версии цен ──
  @Get('owner/plans') @PcNeed('owner.view')
  plans() { return this.billing.plansAll(); }

  @Get('owner/plans/:code/versions') @PcNeed('owner.view')
  planVersions(@Param('code') code: string) { return this.billing.planVersions(code); }

  // ── Общие ключи (§5.6): заменить, проверить, активировать, отозвать — не видя значения ──
  @Get('owner/secrets') @PcNeed('owner.view')
  secrets() { return this.secretsSvc.list(); }

  @Post('owner/secrets') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async addSecret(@CurrentPc() pc: PcAuth, @Body() dto: SecretDto, @Req() req: Request) {
    const r = await this.secretsSvc.add(dto.name, dto.value, { note: dto.note?.trim() || null, expiresAt: dto.expiresAt ?? null, by: pc.accountId });
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'secret.add', target: dto.name, meta: { version: r.version, check: r.check.ok }, ip: req.ip });
    return r;
  }

  @Post('owner/secrets/:id/check') @PcNeed('owner.manage') @HttpCode(200)
  checkSecret(@Param('id') id: string) { return this.secretsSvc.check(id); }

  @Post('owner/secrets/:id/activate') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async activateSecret(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Req() req: Request) {
    const r = await this.secretsSvc.activate(id, pc.accountId);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'secret.activate', target: id, meta: { name: r.name ?? null }, ip: req.ip });
    return r;
  }

  @Post('owner/secrets/:id/revoke') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async revokeSecret(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: ReasonDto, @Req() req: Request) {
    if (!dto.reason.trim()) throw AppException.validation('Укажите причину отзыва');
    const r = await this.secretsSvc.revoke(id, pc.accountId, dto.reason.trim());
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'secret.revoke', target: id, meta: { name: r.name ?? null, wasActive: r.wasActive ?? false, reason: dto.reason.trim() }, ip: req.ip });
    return r;
  }

  /** Перевод оплаченных подписок на новую цену (§5.4): список, назначить, отменить. */
  @Get('owner/plans/:code/moves') @PcNeed('owner.view')
  priceMoves(@Param('code') code: string) { return this.billing.priceMoves(code); }

  @Post('owner/plans/:code/moves') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async createMove(@CurrentPc() pc: PcAuth, @Param('code') code: string, @Body() dto: MoveDto, @Req() req: Request) {
    const r = await this.billing.createPriceMove(code, dto.applyFrom, dto.note?.trim() || null, pc.accountId);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'plan.price_move', target: code, meta: { ...r, applyFrom: dto.applyFrom }, ip: req.ip });
    return r;
  }

  @Post('owner/moves/:id/cancel') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async cancelMove(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Req() req: Request) {
    if (!(await this.billing.cancelPriceMove(id, pc.accountId))) throw AppException.notFound('Перевод не найден или уже отменён');
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'plan.price_move_cancel', target: id, meta: {}, ip: req.ip });
    return { ok: true };
  }

  @Post('owner/plans') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async savePlan(@CurrentPc() pc: PcAuth, @Body() dto: PlanDto, @Req() req: Request) {
    const r = await this.billing.savePlan({
      code: dto.code, title: dto.title.trim(), priceRub: dto.priceRub, priceYearRub: dto.priceYearRub ?? null,
      maxMembers: dto.maxMembers ?? null, description: dto.description?.trim() ?? '', sortOrder: dto.sortOrder ?? 0,
      isActive: dto.isActive, changedBy: pc.email,
    });
    await this.repo.audit({
      accountId: pc.accountId, app: pc.app, action: 'plan.save', target: dto.code,
      meta: { priceRub: dto.priceRub, priceYearRub: dto.priceYearRub ?? null, maxMembers: dto.maxMembers ?? null, isActive: dto.isActive }, ip: req.ip,
    });
    return r;
  }

  // ── Общий ИИ: выключатели и бюджет ──
  @Get('owner/ai') @PcNeed('owner.view')
  async ai() {
    const [config, decision, sharedSpentUsd, tenants, budget] = await Promise.all([
      this.aiGuard.config(), this.aiGuard.decision(), this.aiGuard.sharedSpentUsd(true), this.stats.aiMonth(), this.aiGuard.budgetNow(),
    ]);
    // heldUsd — зарезервировано идущими запросами (§5.5): потолок считает и их
    return { config, decision, sharedSpentUsd, tenants, heldUsd: budget?.heldUsd ?? 0 };
  }

  // #5618: деньги у поставщиков — расход за день, остаток, предупреждения, предел проверок
  @Get('owner/ai/spend') @PcNeed('owner.view')
  aiSpend() { return this.spend.view(); }

  @Post('owner/ai/spend') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async setAiSpend(@CurrentPc() pc: PcAuth, @Body() dto: SpendDto, @Req() req: Request) {
    const balances: Partial<Record<MoneyProvider, number | null>> = {};
    for (const [k, v] of Object.entries(dto.balances ?? {})) {
      if (!(MONEY_PROVIDERS as readonly string[]).includes(k)) throw AppException.validation(`Поставщика ${k} нет`);
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1_000_000)) throw AppException.validation('Остаток — число в долларах');
      balances[k as MoneyProvider] = v;
    }
    const cfg = await this.spend.save({ checksDailyUsd: dto.checksDailyUsd, balances });
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'ai.spend', target: null, meta: { checksDailyUsd: dto.checksDailyUsd, balances }, ip: req.ip });
    return cfg;
  }

  @Post('owner/ai/spend/test-alert') @PcNeed('owner.manage') @HttpCode(200)
  testSpendAlert() { return this.spend.testAlert(); }

  @Post('owner/ai') @PcNeed('owner.manage') @PcStepUp() @HttpCode(200)
  async setAi(@CurrentPc() pc: PcAuth, @Body() dto: AiGuardDto, @Req() req: Request) {
    const before = await this.aiGuard.config();
    // выключить без причины нельзя: через месяц никто не вспомнит, почему ИИ молчит (§5.5)
    if ((dto.allOff && !before.allOff && !dto.allReason?.trim()) || (dto.sharedOff && !before.sharedOff && !dto.sharedReason?.trim())) {
      throw AppException.validation('Укажите причину выключения');
    }
    const next = normalizeGuard(dto);
    await this.aiGuard.save(next);
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'ai.guard', meta: { from: before, to: next }, ip: req.ip });
    return next;
  }

  // ── Консоль разработчика ──
  @Get('dev/status') @PcNeed('dev.view')
  devStatus() { return this.dev.status(); }

  @Get('dev/releases') @PcNeed('dev.view')
  async devReleases() {
    const [releases, backups] = await Promise.all([this.dev.releases(), this.dev.backups()]);
    return { releases, backups };
  }

  @Get('dev/errors') @PcNeed('dev.view')
  devErrors(@Query('status') status?: string, @Query('source') source?: string, @Query('q') q?: string) {
    return this.errors.list({
      status: ['new', 'fixed', 'ignored'].includes(status ?? '') ? status : undefined,
      source: ['server', 'web', 'mobile'].includes(source ?? '') ? source : undefined,
      q: q?.slice(0, 100),
    });
  }

  @Get('dev/errors/:id') @PcNeed('dev.view')
  async devError(@Param('id') id: string) {
    const e = await this.errors.one(id);
    if (!e) throw AppException.notFound('Ошибка не найдена');
    return e;
  }

  @Post('dev/errors/:id') @PcNeed('dev.triage') @HttpCode(200)
  async devErrorStatus(@CurrentPc() pc: PcAuth, @Param('id') id: string, @Body() dto: ErrorStatusDto, @Req() req: Request) {
    if (!(await this.errors.setStatus(id, dto.status, dto.note?.trim() || null, dto.version?.trim() || null))) throw AppException.notFound('Ошибка не найдена');
    await this.repo.audit({ accountId: pc.accountId, app: pc.app, action: 'error.status', target: id, meta: { status: dto.status }, ip: req.ip });
    return { ok: true };
  }
}
