import {
  Body, Controller, Delete, Get, Param, Patch, Post, Query, UploadedFile,
  UploadedFiles, UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { TaskAiReplyService } from './task-ai-reply.service';
import type { AiReplyKind } from './task-ai-reply-rules';
import { TaskAssistantService } from './task-assistant.service';
import { TaskReviewService } from './task-review.service';
import { TaskCardService } from './taskcard.service';

class CommentDto {
  // #4955: как в чатах (MESSAGE_MAX на фронте) — длинное сообщение уходит одним, а не ошибкой
  @IsString() @MinLength(1) @MaxLength(8000) body!: string;
  @IsOptional() @IsBoolean() isClientVisible?: boolean;
  /** Ответ на конкретное сообщение: в длинной переписке без этого не разобраться. */
  @IsOptional() @IsString() @MaxLength(32) replyToId?: string;
  /** Выделенный кусок, на который отвечают: в длинном сообщении спорят об одном абзаце. */
  // Цитата — превью, а не содержание: длинную обрезаем, а не отказываем в отправке всего
  // сообщения (#4676: выделенный фрагмент длиннее 600 знаков ронял отправку ответа)
  @Transform(({ value }) => (typeof value === 'string' ? value.slice(0, 600) : value)) @IsOptional() @IsString() @MaxLength(600) replyExcerpt?: string;
  /** Ответ в ветку: в общей ленте его не будет — ради этого ветки и заводились. */
  @IsOptional() @IsString() @MaxLength(32) threadRootId?: string;
  /** Ответ, важный для всех: показывается и в ветке, и в ленте. */
  @IsOptional() @IsBoolean() alsoInChannel?: boolean;
}
class ReadDto {
  @IsString() @MaxLength(32) lastReadId!: string;
}
class ReactionDto {
  @IsString() @MaxLength(16) emoji!: string;
}
class CommentEditDto {
  @IsString() @MinLength(1) @MaxLength(8000) body!: string;
}
class ChecklistDto {
  @IsString() @MinLength(1) @MaxLength(500) text!: string;
}
class AssistantAskDto {
  @IsString() @MinLength(2) @MaxLength(2000) question!: string;
}
class AiReplyDto {
  @IsIn(['reply', 'status', 'thanks']) kind!: AiReplyKind;
  /** Повторное нажатие — другой вариант. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(50) variant?: number;
}
class AssistantChecklistDto {
  @IsArray() @IsString({ each: true }) items!: string[];
}
class ChecklistPatchDto {
  @IsOptional() @IsString() @MaxLength(500) text?: string;
  @IsOptional() @IsBoolean() isDone?: boolean;
}
class WatcherDto {
  @IsOptional() @IsString() userId?: string;
}

@ApiTags('task-card')
@ApiBearerAuth()
@Controller('tasks')
@Roles('owner', 'manager', 'member')
export class TaskCardController {
  constructor(
    private readonly svc: TaskCardService,
    private readonly assistant: TaskAssistantService,
    private readonly review$: TaskReviewService,
    private readonly aiReply: TaskAiReplyService,
  ) {}

  // comments
  @Get(':id/comments')
  /**
   * Переписка задачи. По умолчанию последние сто сообщений: разговор читают с конца,
   * а у импортированной задачи их бывают сотни. `all=1` поднимает всю переписку —
   * этим ходит кнопка «показать предыдущие» и переход к старому сообщению из истории.
   */
  listComments(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('all') all?: string) {
    return this.svc.listComments(u.tenantId, id, u.role, u.userId, all === '1' ? 2000 : 100);
  }
  /**
   * «Дочитал до сюда». Шлём при открытии разговора и когда человек стоит внизу ленты.
   *
   * Отдельной ручкой, а не побочным действием чтения списка: страницу переписки
   * поднимают и кнопкой «показать предыдущие», и переходом к старому сообщению из
   * истории — это не значит, что человек всё прочитал.
   */
  @Post(':id/comments/read')
  markRead(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ReadDto) {
    return this.svc.markRead(u.tenantId, id, u.userId, dto.lastReadId);
  }

  /** Кто докуда дочитал переписку задачи. */
  @Get(':id/comments/readers')
  readers(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.readers(u.tenantId, id);
  }

  @Post(':id/comments')
  addComment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CommentDto) {
    return this.svc.addComment(u.tenantId, id, u.userId, dto.body, dto.isClientVisible === true, dto.replyToId, {
      replyExcerpt: dto.replyExcerpt ?? null,
      threadRootId: dto.threadRootId ?? null,
      alsoInChannel: dto.alsoInChannel === true,
      authorTz: u.clientTz ?? null,
    });
  }

  /**
   * Файл сообщением: скриншот показывают в разговоре, а не «см. вложение».
   *
   * Подпись необязательна — картинка часто говорит сама за себя.
   */
  /**
   * Файлы сообщением в обсуждение задачи: одним запросом можно прислать несколько.
   *
   * Поле называется `files`, но принимаем и старое `file` — на него ходят страницы,
   * открытые до выкладки, и ронять им отправку нельзя.
   */
  @Post(':id/comments/file')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileFieldsInterceptor([{ name: 'files', maxCount: 10 }, { name: 'file', maxCount: 1 }]))
  addCommentFile(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @UploadedFiles() got: { files?: Express.Multer.File[]; file?: Express.Multer.File[] },
    @Body() body: { body?: string; replyToId?: string; replyExcerpt?: string; threadRootId?: string },
  ) {
    const list = [...(got?.files ?? []), ...(got?.file ?? [])];
    if (!list.length) throw AppException.validation('Файл не приложен');
    return this.svc.addCommentWithFile(
      u.tenantId, id, u.userId, list,
      String(body?.body ?? '').slice(0, 8000),
      body?.replyToId ?? null,
      body?.replyExcerpt ? String(body.replyExcerpt).slice(0, 600) : null,
      body?.threadRootId ?? null,
    );
  }
  @Patch(':id/comments/:cid')
  editComment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('cid') cid: string, @Body() dto: CommentEditDto) {
    return this.svc.editComment(u.tenantId, id, cid, u.userId, u.role, dto.body);
  }
  /** Реакция на сообщение — переключатель: повторное нажатие снимает свою. */
  @Post(':id/comments/:cid/reactions')
  react(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Body() dto: ReactionDto,
  ) {
    return this.svc.toggleReaction(u.tenantId, id, cid, u.userId, dto.emoji);
  }

  @Delete(':id/comments/:cid')
  delComment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('cid') cid: string) {
    return this.svc.deleteComment(u.tenantId, id, cid, u.userId, u.role);
  }

  // attachments
  @Get(':id/attachments')
  listAttachments(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.listAttachments(u.tenantId, id);
  }
  /** Ветка обсуждения: корень и ответы (ТЗ-7, разд. 7). */
  @Get(':id/threads/:cid')
  thread(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('cid') cid: string) {
    return this.svc.thread(u.tenantId, id, cid, u.userId, u.role !== 'client');
  }

  /** Закрепить сообщение или снять закрепление (разд. 20). */
  @Post(':id/comments/:cid/pin')
  pin(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('cid') cid: string, @Body() body: { pinned?: boolean }) {
    return this.svc.setPinned(u.tenantId, id, cid, body?.pinned !== false, u);
  }

  @Post(':id/attachments')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file'))
  addAttachment(@CurrentUser() u: AuthUser, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw AppException.validation('file is required');
    return this.svc.attachUploaded(u.tenantId, id, u.userId, file);
  }
  @Delete(':id/attachments/:aid')
  delAttachment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('aid') aid: string) {
    return this.svc.removeAttachment(u.tenantId, id, aid);
  }

  // checklist
  @Get(':id/checklist')
  listChecklist(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.listChecklist(u.tenantId, id);
  }
  @Post(':id/checklist')
  addChecklist(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ChecklistDto) {
    return this.svc.addChecklist(u.tenantId, id, u.userId, dto.text);
  }
  @Patch(':id/checklist/:iid')
  patchChecklist(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('iid') iid: string, @Body() dto: ChecklistPatchDto) {
    return this.svc.updateChecklist(u.tenantId, id, iid, dto, u.userId);
  }
  @Delete(':id/checklist/:iid')
  delChecklist(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('iid') iid: string) {
    return this.svc.deleteChecklist(u.tenantId, id, iid);
  }

  /**
   * Спросить помощника по этой задаче.
   *
   * Контекст собирается на сервере: человек не должен пересказывать постановку,
   * чтобы получить ответ по ней.
   */
  @Post(':id/assistant')
  askAssistant(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AssistantAskDto) {
    return this.assistant.ask(u.tenantId, id, u.userId, dto.question);
  }

  /**
   * «Предложить ответ», «Проверка от AI», «Спасибо» у поля ввода (#4639, #4641, #4642).
   *
   * Возвращает ЧЕРНОВИК: он ложится в поле ввода, отправляет человек сам. В ленту
   * ничего не пишется. Чужая задача — 404, без ключа ИИ — понятный текст.
   */
  @Post(':id/ai-reply')
  aiReplySuggest(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AiReplyDto) {
    return this.aiReply.suggest(u.tenantId, id, { userId: u.userId, role: u.role }, dto.kind, dto.variant ?? 0);
  }

  /**
   * «Проверить задачу с помощью ИИ».
   *
   * Собирает карточку целиком — постановку, чек-лист, переписку, документы и
   * скриншоты — и сверяет обещанное с показанным. Отчёт ложится в переписку задачи.
   * Это не приёмка: решение о закрытии остаётся за постановщиком.
   */
  @Post(':id/review')
  review(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.review$.review(u.tenantId, id, u.userId);
  }

  /** Принять предложенный ИИ чек-лист — решение человека, а не ИИ. */
  @Post(':id/assistant/checklist')
  applyAssistantChecklist(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AssistantChecklistDto) {
    return this.assistant.applyChecklist(u.tenantId, id, u.userId, dto.items).then(() => ({ added: dto.items.length }));
  }

  // labels (assignment on task)
  @Get(':id/labels')
  taskLabels(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.labelsForTask(u.tenantId, id);
  }
  @Post(':id/labels/:labelId')
  assignLabel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('labelId') labelId: string) {
    return this.svc.assignLabel(u.tenantId, id, labelId, u.userId);
  }
  @Delete(':id/labels/:labelId')
  unassignLabel(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('labelId') labelId: string) {
    return this.svc.unassignLabel(u.tenantId, id, labelId);
  }

  // watchers
  @Post(':id/watchers')
  addWatcher(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: WatcherDto) {
    return this.svc.addWatcher(u.tenantId, id, dto.userId ?? u.userId);
  }
  @Delete(':id/watchers/:userId')
  removeWatcher(@CurrentUser() u: AuthUser, @Param('id') id: string, @Param('userId') userId: string) {
    return this.svc.removeWatcher(u.tenantId, id, userId);
  }

  // activity
  @Get(':id/activity')
  activity(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.activityLog(u.tenantId, id);
  }
}
