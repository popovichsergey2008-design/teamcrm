import { Body, Controller, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '../../common/auth/decorators';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AuthUser } from '../../common/auth/jwt.types';
import { AgentLoopsService } from './agent-loops.service';

class PrefsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(20) dailyLimit?: number;
  @IsOptional() @IsBoolean() digestEnabled?: boolean;
  @IsOptional() @IsString() @MaxLength(5) digestTime?: string | null;
}
class PressDto { @IsInt() @Min(0) @Max(2) index!: number }
class FeedbackDto { @IsIn(['useful', 'mute', 'why']) value!: 'useful' | 'mute' | 'why' }
class UnmuteDto { @IsString() @MaxLength(200) topic!: string }

/** #5176: фоновый помощник — настройки человека и кнопки под его сообщениями. Журнал и режимы — в консоли (pc/agent/loops). */
@UseGuards(JwtAuthGuard)
@Controller('agent-loops')
export class AgentLoopsController {
  constructor(private readonly svc: AgentLoopsService) {}

  @Get('prefs') prefs(@CurrentUser() u: AuthUser) { return this.svc.prefs(u.tenantId, u.userId); }
  @Put('prefs') save(@CurrentUser() u: AuthUser, @Body() dto: PrefsDto) { return this.svc.savePrefs(u.tenantId, u.userId, dto); }
  @Post('mutes/restore') @HttpCode(200) unmute(@CurrentUser() u: AuthUser, @Body() dto: UnmuteDto) { return this.svc.unmute(u.tenantId, u.userId, dto.topic); }
  @Post('messages/:id/press') @HttpCode(200) press(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: PressDto) {
    return this.svc.press(u.tenantId, { userId: u.userId, role: u.role }, id, dto.index);
  }
  @Post('messages/:id/feedback') @HttpCode(200) feedback(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: FeedbackDto) {
    return this.svc.feedback(u.tenantId, u.userId, id, dto.value);
  }
}
