import { Body, Controller, Get, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { MeetingsService } from './meetings.service';
import { PostcallService } from './postcall.service';

class CreateMeetingDto {
  @IsString() @MinLength(2) @MaxLength(255) title!: string;
  @IsOptional() @IsString() projectId?: string;
  @IsOptional() @IsString() happenedAt?: string;
  /** Чат, к которому относится встреча: карточка с итогом придёт туда, а сайдбар покажет её в «Митах». */
  @IsOptional() @IsString() chatId?: string;
}

class MeetingProjectDto {
  @IsOptional() @IsString() @MaxLength(20) projectId?: string | null;
}

class SummaryAddDto {
  @IsString() @MinLength(3) @MaxLength(6000) text!: string;
}

class CompletePostcallDto {
  /** Письмо клиенту отправлено с экрана итогов — разбор закрыт полностью. */
  @IsOptional() @IsBoolean() followupSent?: boolean;
}

class ApplyDraftDto {
  @IsOptional() @IsString() @MaxLength(255) title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() assigneeId?: string;
  @IsOptional() @IsString() projectId?: string;
  /** Срок: ISO или '' — убрать. */
  @IsOptional() @IsString() deadlineAt?: string;
  @IsOptional() @IsIn(['', 'low', 'normal', 'high', 'urgent']) priority?: string;
  /** фрагмент записи (ТЗ-25): «Разрешить фрагмент» или «Создать без аудио» */
  @IsOptional() @IsIn(['allow', 'none']) audio?: 'allow' | 'none';
  /** теги задачи (#4604): набор целиком, [] — без тегов */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) tagIds?: string[];
}

class BatchItemDto extends ApplyDraftDto {
  @IsString() draftId!: string;
}

class CreateBatchDto {
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => BatchItemDto) items!: BatchItemDto[];
  /** нажали «Подтвердить всё» (ТЗ-25) — для доли разборов одним нажатием */
  @IsOptional() @IsBoolean() confirmAll?: boolean;
}

/** Встречи: загрузка записи → стенограмма → сводка → черновики задач. Заказчику недоступно. */
@ApiTags('meetings')
@ApiBearerAuth()
@Controller('meetings')
@Roles('owner', 'manager', 'member')
export class MeetingsController {
  constructor(private readonly meetings: MeetingsService, private readonly postcall: PostcallService) {}

  @Get()
  list(@CurrentUser() u: AuthUser) {
    return this.meetings.list(u.tenantId, { userId: u.userId, role: u.role });
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateMeetingDto, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw AppException.validation('Приложите запись встречи или файл субтитров (.vtt/.srt)');
    return this.meetings.create(u.tenantId, u.userId, dto, file);
  }

  /** Мои неразобранные итоги встреч (ТЗ-22): плашка «итоги не разобраны». */
  @Get('postcall/pending')
  pendingPostcall(@CurrentUser() u: AuthUser) {
    return this.postcall.pending(u.tenantId, u.userId);
  }

  /** Качество итогов встреч (§52): руководителю — принимают ли черновики, где ИИ ошибается. */
  @Get('postcall/quality')
  @Roles('owner', 'manager')
  postcallQuality(@CurrentUser() u: AuthUser, @Query('days') days?: string) {
    return this.postcall.quality(u.tenantId, Math.min(Math.max(Number(days) || 30, 1), 180));
  }

  /** Номер встречи по комнате созвона: экран итогов ждёт, пока допишется запись. */
  @Get('postcall/by-room/:roomId')
  postcallByRoom(@CurrentUser() u: AuthUser, @Param('roomId') roomId: string) {
    return this.meetings.postcallByRoom(u.tenantId, roomId, { userId: u.userId, role: u.role });
  }

  @Get(':id/postcall')
  postcallView(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.meetings.postcallView(u.tenantId, id, { userId: u.userId, role: u.role });
  }

  /** «Создать выбранные задачи»: пакет со встречи, упавшие пункты повторяются отдельно. */
  @Post(':id/postcall/tasks/create-batch')
  async createBatch(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CreateBatchDto) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.createBatch(u.tenantId, u.userId, id, dto.items, dto.confirmAll === true);
  }

  /** #4779, п. 5: «Добавить в календарь» — предложенная ИИ следующая встреча. */
  @Post(':id/postcall/next-events/:pid/accept')
  async acceptNextEvent(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('pid') pid: string) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.acceptNextEvent(u.tenantId, id, pid, u.userId);
  }

  @Post(':id/postcall/next-events/:pid/dismiss')
  async dismissNextEvent(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('pid') pid: string) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.dismissNextEvent(u.tenantId, id, pid, u.userId);
  }

  /** «Подготовить пост в Новости»: кандидат по вехе встречи, публикует руководитель. */
  @Post(':id/postcall/news')
  postcallNews(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.meetings.postcallNews(u.tenantId, id, { userId: u.userId, role: u.role });
  }

  /** «Отправить итоги участникам»: каждому сотруднику со встречи, один раз. */
  @Post(':id/postcall/recap')
  async recapPostcall(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.postcall.recap(u.tenantId, id, u.userId);
  }

  /** «Разобрать позже»: итоги остаются в списке, напоминание откладывается. */
  @Post(':id/postcall/snooze')
  async snoozePostcall(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.postcall.snooze(u.tenantId, id, u.userId);
  }

  /** «Завершить разбор»: можно и не делать всё — решение человека сохраняется. */
  @Post(':id/postcall/complete')
  async completePostcall(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CompletePostcallDto) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.postcall.complete(u.tenantId, id, u.userId, dto.followupSent === true);
  }

  /** #5080 п. 2a: «Скачать в Word» — протокол совещания .docx (мимо общего конверта: это файл). */
  @Get(':id/protocol.docx')
  async protocol(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('tz') tz: string | undefined, @Res() res: Response) {
    const zone = tz && /^[A-Za-z_]+\/[A-Za-z_]+$/.test(tz) ? tz : 'Europe/Moscow';
    const { buffer, fileName } = await this.meetings.protocolDocx(u.tenantId, id, { userId: u.userId, role: u.role }, zone);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="protocol-${id}.docx"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.send(buffer);
  }

  @Get(':id')
  details(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.meetings.details(u.tenantId, id, { userId: u.userId, role: u.role });
  }

  @Post(':id/retry')
  async retry(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.retry(u.tenantId, id);
  }

  /** #5338 п. 2: проект созвона — тогда его итоги и расшифровка попадают в Инфоцентр проекта. */
  @Post(':id/project')
  async setProject(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: MeetingProjectDto) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.setProject(u.tenantId, id, dto.projectId ?? null, { userId: u.userId, role: u.role });
  }

  /** Дополнить сводку голосом или текстом (19.11.2026): то, что ИИ пропустил. */
  @Post(':id/summary/add')
  async addToSummary(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: SummaryAddDto) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.addToSummary(u.tenantId, id, u.userId, dto.text);
  }

  /** «Разобрать заново»: итоги и задачи по готовой стенограмме, без повторного распознавания. */
  @Post(':id/reanalyze')
  async reanalyze(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    await this.meetings.assertVisible(u.tenantId, id, { userId: u.userId, role: u.role });
    return this.meetings.reanalyze(u.tenantId, id);
  }

  /** Подтверждение черновика — единственный путь, которым встреча превращается в задачу. */
  @Post('drafts/:draftId/apply')
  async apply(@CurrentUser() u: AuthUser, @Param('draftId') draftId: string, @Body() dto: ApplyDraftDto) {
    await this.meetings.assertDraftVisible(u.tenantId, draftId, { userId: u.userId, role: u.role });
    return this.meetings.applyDraft(u.tenantId, u.userId, draftId, dto);
  }

  /** Из какой встречи выросла задача — для обратной ссылки в её карточке. */
  @Get('of-task/:taskId')
  ofTask(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string) {
    return this.meetings.meetingOfTask(u.tenantId, taskId);
  }

  /**
   * Правка черновика до создания задачи: название, описание, исполнитель, проект.
   * Отдельно от «применить» — человек правит список в несколько заходов.
   */
  @Post('drafts/:draftId')
  async updateDraft(@CurrentUser() u: AuthUser, @Param('draftId') draftId: string, @Body() dto: ApplyDraftDto) {
    await this.meetings.assertDraftVisible(u.tenantId, draftId, { userId: u.userId, role: u.role });
    return this.meetings.updateDraft(u.tenantId, draftId, dto);
  }

  @Post('drafts/:draftId/reject')
  async reject(@CurrentUser() u: AuthUser, @Param('draftId') draftId: string) {
    await this.meetings.assertDraftVisible(u.tenantId, draftId, { userId: u.userId, role: u.role });
    return this.meetings.rejectDraft(u.tenantId, draftId);
  }
}
