import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { CatcherService } from './catcher.service';

class AcceptDto {
  /** «Взять себе» — исполнитель берёт задачу на себя */
  @IsOptional() @IsBoolean() take?: boolean;
  /** выбор из двух подходящих (два Сергея) */
  @IsOptional() @IsString() @MaxLength(20) assigneeId?: string;
}
class DismissDto {
  @IsOptional() @IsIn(['not_agreement', 'wrong_person', 'wrong_due', 'has_task', 'skip']) reason?: string;
}
class RareDto {
  @IsString() @MaxLength(20) chatId!: string;
  @IsBoolean() yes!: boolean;
}

class SettingsDto {
  @IsOptional() @IsBoolean() catcherOn?: boolean;
  @IsOptional() @IsBoolean() meetingOn?: boolean;
  @IsOptional() @IsBoolean() selfOn?: boolean;
  @IsOptional() @IsIn(['rare', 'normal', 'often']) frequency?: 'rare' | 'normal' | 'often';
  @IsOptional() @IsString() @Matches(/^(|([01]\d|2[0-3]):[0-5]\d)$/) workEnd?: string;
}
class SpaceDto {
  @IsOptional() @IsBoolean() allOff?: boolean;
  @IsOptional() @IsBoolean() clientChats?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) excludedChats?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) excludedProjects?: string[];
}

/** #5228: «Ловец договорённостей» — плашки под сообщениями (видят автор и исполнитель). */
@ApiTags('catcher')
@ApiBearerAuth()
@Controller('catcher')
@Roles('owner', 'manager', 'member')
export class CatcherController {
  constructor(private readonly svc: CatcherService) {}

  private me(u: AuthUser) { return { userId: u.userId, role: u.role }; }

  // ── этап 2 ── (статичные маршруты — выше «:id»)
  @Get('inbox')
  inbox(@CurrentUser() u: AuthUser) { return this.svc.inbox(u.tenantId, this.me(u)); }

  @Get('settings')
  settings(@CurrentUser() u: AuthUser) { return this.svc.settings(u.tenantId, this.me(u)); }

  @Put('settings')
  saveSettings(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto) {
    return this.svc.saveSettings(u.tenantId, this.me(u), { ...dto, ...(dto.workEnd !== undefined ? { workEnd: dto.workEnd || null } : {}) });
  }

  @Get('space')
  @Roles('owner', 'manager')
  space(@CurrentUser() u: AuthUser) { return this.svc.space(u.tenantId, this.me(u)); }

  @Put('space')
  @Roles('owner', 'manager')
  saveSpace(@CurrentUser() u: AuthUser, @Body() dto: SpaceDto) { return this.svc.saveSpace(u.tenantId, this.me(u), dto); }

  @Post('meetings/:meetingId/opened') @HttpCode(200)
  meetingOpened(@CurrentUser() u: AuthUser, @Param('meetingId') id: string) { return this.svc.meetingOpened(u.tenantId, id, this.me(u)); }

  @Post('mdrafts/:draftId/remind') @HttpCode(200)
  remindMeeting(@CurrentUser() u: AuthUser, @Param('draftId') id: string) { return this.svc.remindMeetingDraft(u.tenantId, id, this.me(u)); }

  @Post(':id/sticker') @HttpCode(200)
  sticker(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.sticker(u.tenantId, id, this.me(u)); }

  @Get('chats/:chatId')
  forChat(@CurrentUser() u: AuthUser, @Param('chatId') chatId: string) { return this.svc.forChat(u.tenantId, chatId, this.me(u)); }

  @Get('of-task/:taskId')
  ofTask(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string) { return this.svc.ofTask(u.tenantId, taskId, this.me(u)); }

  @Get(':id/edit')
  edit(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.editData(u.tenantId, id, this.me(u)); }

  @Post(':id/accept') @HttpCode(200)
  accept(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AcceptDto) {
    return this.svc.accept(u.tenantId, id, this.me(u), { take: dto.take === true, ...(dto.assigneeId ? { assigneeId: dto.assigneeId } : {}) });
  }

  @Post(':id/dismiss') @HttpCode(200)
  dismiss(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: DismissDto) { return this.svc.dismiss(u.tenantId, id, this.me(u), dto.reason ?? null); }

  @Post(':id/restore') @HttpCode(200)
  restore(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.restore(u.tenantId, id, this.me(u)); }

  @Post('rare') @HttpCode(200)
  rare(@CurrentUser() u: AuthUser, @Body() dto: RareDto) { return this.svc.rare(u.tenantId, this.me(u), dto.chatId, dto.yes); }
}
