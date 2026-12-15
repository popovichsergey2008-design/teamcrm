import { Body, Controller, Headers, HttpCode, Ip, Post } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { timingSafeEqual } from 'crypto';
import { Public } from '../../common/auth/decorators';
import { AppException } from '../../common/http/app-exception';
import { AuthThrottleService } from '../auth/auth-throttle.service';
import { sharedSecret } from '../shared-secrets/secrets-registry';
import { SalesLeadsService } from './sales-leads.service';
import { spamReason } from './lead-rules';

/** Заявка с сайта или из бота (#5268, п. 3). */
class SalesLeadDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(160) company?: string;
  @IsOptional() @IsString() @MaxLength(40) teamSize?: string;
  @IsOptional() @IsString() @MaxLength(254) email?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(64) telegram?: string;
  /** site — форма сайта, bot — бот, manual — вручную */
  @IsOptional() @IsIn(['site', 'bot', 'manual']) channel?: 'site' | 'bot' | 'manual';
  /** название формы на сайте: «Демо», «Тарифы», «Партнёрам» */
  @IsOptional() @IsString() @MaxLength(120) form?: string;
  @IsOptional() @IsString() @MaxLength(4000) message?: string;
  @IsOptional() @IsString() @MaxLength(200) utm_source?: string;
  @IsOptional() @IsString() @MaxLength(200) utm_medium?: string;
  @IsOptional() @IsString() @MaxLength(200) utm_campaign?: string;
  @IsOptional() @IsString() @MaxLength(200) utm_content?: string;
  @IsOptional() @IsString() @MaxLength(200) utm_term?: string;
  @IsOptional() @IsString() @MaxLength(64) yclid?: string;
  @IsOptional() @IsString() @MaxLength(80) partner?: string;
  /** согласие на обработку персональных данных отмечено в форме */
  @IsOptional() @IsBoolean() consent?: boolean;
  /** поле-ловушка: человек его не видит, бот заполняет */
  @IsOptional() @IsString() @MaxLength(200) website?: string;
}

const CHANNEL: Record<string, string> = { site: 'Форма сайта', bot: 'Бот', manual: 'Вручную' };
const RULE = { name: 'leads:ip', limit: 20, windowSec: 60 * 60 };

function sameKey(a: string, b: string): boolean {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

@Controller('leads')
export class SalesLeadsController {
  constructor(private readonly leads: SalesLeadsService, private readonly throttle: AuthThrottleService) {}

  /** POST /api/leads — ключ в заголовке X-Leads-Key (owner.qevo.one → «Ключи» → LEADS_API_KEY). */
  @Public()
  @Post()
  @HttpCode(200)
  async create(@Body() dto: SalesLeadDto, @Headers('x-leads-key') key: string | undefined, @Ip() ip: string) {
    const secret = sharedSecret('LEADS_API_KEY');
    if (!this.leads.enabled || !secret) throw AppException.forbidden('Приём заявок не настроен');
    if (!key || !sameKey(key, secret)) throw AppException.unauthorized('Неверный ключ');
    await this.throttle.hit(RULE, ip);
    const spam = spamReason(dto);
    // ловушку отвечаем «принято», чтобы бот не подбирал обход
    if (spam === 'trap') return { accepted: true };
    if (spam === 'no_contact') throw AppException.validation('Нужна почта или телефон');
    if (spam) throw AppException.validation('Заявка похожа на спам');
    const r = await this.leads.upsert({
      name: dto.name, company: dto.company, teamSize: dto.teamSize, email: dto.email, phone: dto.phone, telegram: dto.telegram,
      source: CHANNEL[dto.channel ?? 'site'], form: dto.form, message: dto.message,
      utm: { utm_source: dto.utm_source, utm_medium: dto.utm_medium, utm_campaign: dto.utm_campaign, utm_content: dto.utm_content, utm_term: dto.utm_term, yclid: dto.yclid },
      partner: dto.partner, consent: dto.consent === undefined ? null : { given: dto.consent, at: dto.consent ? new Date() : null }, at: new Date(),
    });
    return { accepted: true, leadId: r.id, duplicate: r.duplicate };
  }
}
