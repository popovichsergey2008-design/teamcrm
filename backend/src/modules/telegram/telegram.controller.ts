import { Body, Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { AppException } from '../../common/http/app-exception';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { TelegramSender } from './telegram.sender';
import { TelegramService } from './telegram.service';

class ContactDto { @IsOptional() @IsString() @MaxLength(80) value?: string }

@ApiTags('telegram')
@ApiBearerAuth()
@Controller('me/telegram')
export class TelegramController {
  constructor(
    private readonly telegram: TelegramService,
    private readonly sender: TelegramSender,
  ) {}

  /**
   * Привязан ли Telegram. Нужно самому человеку: в чат дублируются уведомления
   * с почты, и без этой отметки непонятно, придут они или нет.
   */
  @Get('status')
  async status(@CurrentUser() user: AuthUser) {
    const [chatId, botName, invite] = await Promise.all([
      this.telegram.chatIdOf(user.tenantId, user.userId),
      this.sender.username(),
      this.telegram.inviteOn(),
    ]);
    // Ссылка на сам чат с ботом: без неё человек с кодом на руках должен искать
    // бота поиском по имени — и находит в том числе чужих похожих.
    return { linked: !!chatId, botUrl: botName ? `https://t.me/${botName}` : null, invite };
  }

  /**
   * Выдать одноразовый код привязки (любая internal-роль для себя).
   * Вместе с кодом — ссылка t.me/бот?start=КОД: по ней Telegram сам отправит код
   * боту при нажатии «Запустить», переписывать руками ничего не нужно.
   */
  @Post('link-code')
  async linkCode(@CurrentUser() user: AuthUser) {
    const [issued, botName] = await Promise.all([this.telegram.issueLinkCode(user.tenantId, user.userId), this.sender.username()]);
    const botUrl = botName ? `https://t.me/${botName}` : null;
    return { ...issued, botUrl, startUrl: botUrl ? `${botUrl}?start=${issued.code}` : null };
  }

  /**
   * #5467: «Удобнее переписываться в WhatsApp?» — номер или ник для связи с командой Qevo.
   * Пустая строка — убрать. Видит только владелец платформы в консоли.
   */
  @Post('contact')
  @HttpCode(200)
  async contact(@CurrentUser() user: AuthUser, @Body() dto: ContactDto) {
    const value = String(dto.value ?? '').trim().slice(0, 80);
    if (value && !/^[+\d\s()@._a-zA-Z-]{3,80}$/.test(value)) throw AppException.validation('Проверьте номер или ник');
    await this.telegram.saveContact(user.tenantId, user.userId, value || null);
    return { ok: true };
  }

  /** Отвязать свой Telegram: сменил аккаунт, отдал телефон, просто больше не хочет. */
  @Delete('link')
  async unlink(@CurrentUser() user: AuthUser) {
    await this.telegram.unlink(user.tenantId, user.userId);
    return { ok: true };
  }
}
