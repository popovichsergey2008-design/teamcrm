import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsISO8601, IsNumber, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { BotReminders } from './bot-reminders.service';

class EditDto {
  @IsOptional() @IsString() @MaxLength(500) text?: string;
  @IsOptional() @IsISO8601() when?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(200) repeat?: string | null;
}
class SnoozeDto {
  @IsNumber() minutes!: number;
}

/** Напоминания бота (ТЗ-18, #5661). Личные: каждый запрос — только свои. */
@ApiTags('anthill')
@ApiBearerAuth()
@Controller('anthill/reminders')
@Roles('owner', 'manager', 'member')
export class BotRemindersController {
  constructor(private readonly svc: BotReminders) {}

  @Get() list(@CurrentUser() u: AuthUser) { return this.svc.list(u.tenantId, u.userId); }
  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.get(u.tenantId, u.userId, id); }
  @Patch(':id') edit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: EditDto) { return this.svc.edit(u.tenantId, u.userId, id, dto); }
  @Post(':id/done') @HttpCode(200) done(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.done(u.tenantId, u.userId, id); }
  @Post(':id/snooze') @HttpCode(200) snooze(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: SnoozeDto) {
    return this.svc.snooze(u.tenantId, u.userId, id, dto.minutes);
  }
  @Delete(':id') stop(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.stop(u.tenantId, u.userId, id); }
}
