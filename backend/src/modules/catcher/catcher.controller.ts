import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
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

/** #5228: «Ловец договорённостей» — плашки под сообщениями (видят автор и исполнитель). */
@ApiTags('catcher')
@ApiBearerAuth()
@Controller('catcher')
@Roles('owner', 'manager', 'member')
export class CatcherController {
  constructor(private readonly svc: CatcherService) {}

  private me(u: AuthUser) { return { userId: u.userId, role: u.role }; }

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
