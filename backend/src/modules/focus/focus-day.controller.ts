import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { CHANGE_REASONS, FocusDayService } from './focus-day.service';
import { SecurityService } from '../security/security.service';

class AddItemDto {
  /** ключ кандидата из «остальных»: task:15 · review:15 · approval:4 */
  @IsString() @MaxLength(40) key!: string;
  /** на какое место (1–3); занятое — заменяется */
  @IsOptional() @IsInt() @Min(1) @Max(3) rank?: number;
  /** почему заменили то, что было на этом месте (волна 9) */
  @IsOptional() @IsIn(CHANGE_REASONS as unknown as string[]) reason?: string;
}

class RemoveItemDto {
  @IsOptional() @IsIn(CHANGE_REASONS as unknown as string[]) reason?: string;
}

class PinDto {
  @IsBoolean() pinned!: boolean;
}

class ReorderDto {
  @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) ids!: string[];
}

class DismissDto {
  @IsString() @MaxLength(40) key!: string;
}

class CloseDto {
  /** элементы плана, которые закрепить на завтра (только свои задачи) */
  @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) tomorrow!: string[];
  /** тихий режим до начала следующего рабочего дня */
  @IsBoolean() quiet!: boolean;
}

class SettingsDto {
  @IsBoolean() enabled!: boolean;
}

class FeedbackDto {
  @IsIn([1, -1]) value!: 1 | -1;
}

/**
 * «Фокус дня» — дневной план человека (ТЗ-16, п. 94–95). Всё только про себя:
 * чужой план не читается и не меняется ни одной ручкой.
 */
@ApiTags('focus')
@ApiBearerAuth()
@Controller('focus/today')
@Roles('owner', 'manager', 'member')
export class FocusDayController {
  constructor(private readonly day: FocusDayService, private readonly security: SecurityService) {}

  private v(u: AuthUser) {
    return { tenantId: u.tenantId, userId: u.userId, role: u.role };
  }

  /** Экран целиком: план, тройка, сколько ещё, ждут решения, предложение замены. */
  @Get()
  today(@CurrentUser() u: AuthUser) {
    return this.day.today(this.v(u));
  }

  /** Включён ли новый фокус и метрики за две недели — владелец и руководители. */
  @Get('settings')
  @Roles('owner', 'manager')
  settingsView(@CurrentUser() u: AuthUser) {
    return this.day.settings(u.tenantId);
  }

  /** Включить новый «Фокус дня» организации — владелец, право управления организацией. */
  @Patch('settings')
  async settings(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto) {
    await this.security.require(u.tenantId, u.userId, 'organization.manage', 'Новый «Фокус дня» включает владелец организации');
    return this.day.setEnabled(u.tenantId, dto.enabled);
  }

  /** #4926: «Ждут проверки» — список задач, которые сданы и ждут чужой проверки. */
  @Get('waiting-review')
  waitingReview(@CurrentUser() u: AuthUser) {
    return this.day.waitingReviewList(this.v(u));
  }

  @Get('backlog')
  backlog(@CurrentUser() u: AuthUser) {
    return this.day.backlog(this.v(u));
  }

  @Post('accept')
  accept(@CurrentUser() u: AuthUser) {
    return this.day.accept(this.v(u));
  }

  /** «Пересмотреть с ИИ»: сделанное — из тройки, на свободные места — новые (#1532). */
  @Post('refresh')
  refresh(@CurrentUser() u: AuthUser) {
    return this.day.refresh(this.v(u));
  }

  @Post('recalculate')
  recalculate(@CurrentUser() u: AuthUser) {
    return this.day.recalculate(this.v(u));
  }

  @Post('items')
  add(@CurrentUser() u: AuthUser, @Body() dto: AddItemDto) {
    return this.day.add(this.v(u), dto);
  }

  @Post('items/reorder')
  reorder(@CurrentUser() u: AuthUser, @Body() dto: ReorderDto) {
    return this.day.reorder(this.v(u), dto.ids);
  }

  @Delete('items/:itemId')
  remove(@CurrentUser() u: AuthUser, @Param('itemId') itemId: string, @Body() dto: RemoveItemDto) {
    return this.day.remove(this.v(u), itemId, dto?.reason);
  }

  /** #5049: «Поменять через ИИ» — на это же место лучшая из ещё не предложенных. */
  @Post('items/:itemId/swap')
  swap(@CurrentUser() u: AuthUser, @Param('itemId') itemId: string, @Body() dto: RemoveItemDto) {
    return this.day.swap(this.v(u), itemId, dto?.reason);
  }

  /** #5115: «Добавить через ИИ» у свободного слота — лучшая из ещё не предложенных сегодня. */
  @Post('slots/:rank/fill')
  fill(@CurrentUser() u: AuthUser, @Param('rank') rank: string) {
    return this.day.fillSlot(this.v(u), Number(rank));
  }

  @Patch('items/:itemId/pin')
  pin(@CurrentUser() u: AuthUser, @Param('itemId') itemId: string, @Body() dto: PinDto) {
    return this.day.pin(this.v(u), itemId, dto.pinned);
  }

  @Get('close')
  closeSummary(@CurrentUser() u: AuthUser) {
    return this.day.closeSummary(this.v(u));
  }

  @Post('close')
  close(@CurrentUser() u: AuthUser, @Body() dto: CloseDto) {
    return this.day.close(this.v(u), dto);
  }

  @Post('reopen')
  reopen(@CurrentUser() u: AuthUser) {
    return this.day.reopen(this.v(u));
  }

  @Post('dismiss')
  dismiss(@CurrentUser() u: AuthUser, @Body() dto: DismissDto) {
    return this.day.dismiss(this.v(u), dto.key);
  }

  @Post('feedback')
  feedback(@CurrentUser() u: AuthUser, @Body() dto: FeedbackDto) {
    return this.day.feedback(this.v(u), dto.value);
  }
}
