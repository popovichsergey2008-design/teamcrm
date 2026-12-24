import { Body, Controller, Delete, Get, Param, Patch, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Response } from 'express';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { AnthillService, PageContext } from './anthill.service';
import { CustomResponsesService } from '../chats/custom-responses.service';
import { AgentLimits, AnthillAdminService } from './anthill-admin.service';
import { BotStartService } from './bot-start.service';
import { qaMerged } from '../support/qa-base';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { nextRun, parseSchedule, runLabel, scheduleLabel } from './schedule-ru';
import { AnthillRepository } from './anthill.repository';
import { BriefService } from './brief.service';
import { whereNow } from './where-now';

class ContextDto {
  @IsIn(['task', 'project', 'chat', 'meeting']) type!: PageContext['type'];
  @IsString() @MaxLength(32) id!: string;
}
class StartDto {
  @IsOptional() @ValidateNested() @Type(() => ContextDto) context?: ContextDto;
}
class LimitsDto {
  @IsOptional() @IsInt() requestsPerDay?: number;
  @IsOptional() @IsInt() deepPerDay?: number;
  @IsOptional() @IsInt() maxScheduled?: number;
  @IsOptional() @IsInt() maxSkills?: number;
  @IsOptional() @IsInt() contextMessages?: number;
}
class AdminDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) allowedRoles?: string[];
  @IsOptional() @IsBoolean() webSearch?: boolean;
  /** Пустая строка — убрать ключ; поля нет — не трогать. */
  @IsOptional() @IsString() @MaxLength(200) webSearchKey?: string;
  @IsOptional() @IsBoolean() filesAllowed?: boolean;
  @IsOptional() @IsBoolean() actionsAllowed?: boolean;
  @IsOptional() @IsBoolean() integrations?: boolean;
  @IsOptional() @ValidateNested() @Type(() => LimitsDto) limits?: LimitsDto;
  /** Автономность по группам: {"tasks":"confirm","self":"auto"}; чужое значение отбрасывается. */
  @IsOptional() @IsObject() autonomy?: Record<string, string>;
}
class ChannelsDto {
  @IsOptional() @IsBoolean() push?: boolean;
  @IsOptional() @IsBoolean() telegram?: boolean;
}
class SecretaryPrefsDto {
  /** «08:30»; пустая строка или null — выключить */
  @IsOptional() @IsString() @MaxLength(5) morningAt?: string | null;
  @IsOptional() @IsString() @MaxLength(5) eveningAt?: string | null;
  @IsOptional() @IsBoolean() weekdaysOnly?: boolean;
  @IsOptional() @ValidateNested() @Type(() => ChannelsDto) channels?: ChannelsDto;
  @IsOptional() @IsInt() meetingBriefMin?: number | null;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) vipUserIds?: string[];
}
/** #4726: вложение, уже прочитанное ботом (POST anthill/attachments). */
class AttachmentDto {
  @IsString() @MaxLength(200) name!: string;
  @IsString() @MaxLength(21000) text!: string;
}
class AskDto {
  @IsString() @MinLength(2) @MaxLength(8000) question!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => AttachmentDto) attachments?: AttachmentDto[];
  @IsOptional() @ValidateNested() @Type(() => ContextDto) context?: ContextDto;
  /** Навык выбран руками — тогда агент не подбирает свой. */
  @IsOptional() @IsString() @MaxLength(32) skillId?: string;
  /** «Глубокий анализ» (разд. 25): несколько волн поиска и отчёт по разделам. */
  @IsOptional() @IsBoolean() deep?: boolean;
  /** #5592 п. 4: какой экран открыт и телефон ли это — чтобы не советовать открыть уже открытое. */
  @IsOptional() @IsString() @MaxLength(80) screen?: string;
  @IsOptional() @IsBoolean() phone?: boolean;
}
class EditDto {
  /** Значения полей карточки: их состав задаёт сам инструмент (fields). */
  @IsObject() patch!: Record<string, string>;
}
class ResponseDto {
  @IsString() @MinLength(2) @MaxLength(300) trigger!: string;
  @IsString() @MinLength(2) @MaxLength(4000) answer!: string;
  @IsOptional() @IsIn(['keyword', 'exact']) matchKind?: 'keyword' | 'exact';
  @IsOptional() @IsIn(['all', 'channels', 'dms']) scope?: 'all' | 'channels' | 'dms';
  @IsOptional() @IsBoolean() auto?: boolean;
}
class ResponsePatchDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(300) trigger?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(4000) answer?: string;
  @IsOptional() @IsIn(['keyword', 'exact']) matchKind?: 'keyword' | 'exact';
  @IsOptional() @IsIn(['all', 'channels', 'dms']) scope?: 'all' | 'channels' | 'dms';
  @IsOptional() @IsBoolean() auto?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
}
class SkillDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(500) whenToUse?: string;
  @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) steps!: string[];
  @IsOptional() @IsString() @MaxLength(500) output?: string;
  @IsOptional() @IsIn(['private', 'company']) visibility?: 'private' | 'company';
}
class SkillPatchDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(500) whenToUse?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) steps?: string[];
  @IsOptional() @IsString() @MaxLength(500) output?: string;
  @IsOptional() @IsIn(['private', 'company']) visibility?: 'private' | 'company';
  @IsOptional() @IsIn(['active', 'archived']) status?: 'active' | 'archived';
}
class MemoryDto {
  @IsIn(['preference', 'topic']) type!: 'preference' | 'topic';
  @IsString() @MinLength(2) @MaxLength(160) title!: string;
  @IsString() @MinLength(2) @MaxLength(600) content!: string;
}
class MemoryPatchDto {
  @IsString() @MinLength(2) @MaxLength(160) title!: string;
  @IsString() @MinLength(2) @MaxLength(600) content!: string;
}
class SchedulePreviewDto {
  @IsString() @MaxLength(200) schedule!: string;
}
class ScheduleDto {
  @IsString() @MinLength(2) @MaxLength(160) title!: string;
  @IsString() @MinLength(5) @MaxLength(2000) instruction!: string;
  /** Фраза о повторении целиком: её разбирают правила, а не модель. */
  @IsString() @MinLength(3) @MaxLength(200) schedule!: string;
}
class SchedulePatchDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(160) title?: string;
  @IsOptional() @IsString() @MinLength(5) @MaxLength(2000) instruction?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(200) schedule?: string;
  @IsOptional() @IsIn(['active', 'paused', 'done']) status?: 'active' | 'paused' | 'done';
}
class FeedbackDto {
  @IsInt() @IsIn([1, -1]) vote!: 1 | -1;
  // вторая строка — причины для действий (ТЗ-18, §22): «не тот человек», «не надо было выполнять»
  @IsOptional() @IsIn(['inaccurate', 'not_found', 'invented', 'wrong_context', 'wording', 'other',
    'wrong_person', 'wrong_time', 'wrong_tone', 'wrong_document', 'should_not']) reason?: string;
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

/**
 * QEVO Bot (ТЗ-6). Клиенту (портал) агент не показывается: у него свои данные и свой экран.
 */
@ApiTags('anthill')
@ApiBearerAuth()
@Controller('anthill')
@Roles('owner', 'manager', 'member')
export class AnthillController {
  constructor(
    private readonly botTexts: BotTextsService,
    private readonly anthill: AnthillService,
    private readonly responses: CustomResponsesService,
    private readonly admin: AnthillAdminService,
    private readonly briefs: BriefService,
    private readonly botStart: BotStartService,
    private readonly repo: AnthillRepository,
  ) {}

  /** #4893, п. 1: стартовый экран — карточки по данным человека, пример вопроса, подключения. */
  @Get('start')
  async startScreen(@CurrentUser() u: AuthUser) {
    const [screen, web] = await Promise.all([
      this.botStart.start(u.tenantId, u.userId, await this.repo.userTz(u.tenantId, u.userId)),
      this.anthill.webAvailable(u.tenantId),
    ]);
    return { ...screen, web, tz: await this.repo.userTz(u.tenantId, u.userId) };
  }

  /*
    Настройки агента и расход (разд. 52–53).

    Смотреть их может руководство, менять — только владелец: выключатели здесь
    решают, что агенту позволено делать от имени каждого человека в организации.
  */
  @Get('admin')
  // #5035: «Права и лимиты» видят все (только просмотр), меняет владелец
  @Roles('owner', 'manager', 'member')
  async adminSettings(@CurrentUser() u: AuthUser) {
    const [settings, owners] = await Promise.all([this.admin.get(u.tenantId), this.admin.owners(u.tenantId)]);
    return { ...settings, owners };
  }

  @Patch('admin')
  @Roles('owner')
  saveAdmin(@CurrentUser() u: AuthUser, @Body() dto: AdminDto) {
    return this.admin.save(u.tenantId, u.userId, dto as unknown as Partial<{ limits: AgentLimits }> & Omit<AdminDto, 'autonomy'>);
  }

  @Get('admin/usage')
  @Roles('owner', 'manager')
  adminUsage(@CurrentUser() u: AuthUser) {
    return this.admin.usage(u.tenantId);
  }

  /*
    Быстрые ответы (ТЗ-6, разд. 38) — хозяйство руководства: они звучат от имени
    компании в чужих разговорах, и заводить их каждому нельзя.
  */
  @Get('responses')
  @Roles('owner', 'manager')
  listResponses(@CurrentUser() u: AuthUser) {
    return this.responses.list(u.tenantId);
  }

  @Post('responses')
  @Roles('owner', 'manager')
  addResponse(@CurrentUser() u: AuthUser, @Body() dto: ResponseDto) {
    return this.responses.create(u.tenantId, u.userId, dto);
  }

  @Patch('responses/:id')
  @Roles('owner', 'manager')
  editResponse(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: ResponsePatchDto) {
    return this.responses.update(u.tenantId, id, dto);
  }

  @Delete('responses/:id')
  @Roles('owner', 'manager')
  removeResponse(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.responses.remove(u.tenantId, id);
  }

  @Get('sessions')
  sessions(@CurrentUser() u: AuthUser) {
    return this.anthill.sessions(u.tenantId, u.userId);
  }

  /** «+ Новый разговор» — с контекстом страницы, если он есть. */
  @Post('sessions')
  start(@CurrentUser() u: AuthUser, @Body() dto: StartDto) {
    return this.anthill.start(u.tenantId, u.userId, dto.context ?? null);
  }

  @Get('sessions/:id/messages')
  messages(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.messages(u.tenantId, u.userId, id);
  }

  @Delete('sessions/:id')
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.remove(u.tenantId, u.userId, id);
  }

  /**
   * Вложение к вопросу (#4726): скриншот, фото или документ → текст для модели.
   * Файл не сохраняется: бот прочитал и забыл, в вопрос уходит только текст.
   */
  @Post('attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  readAttachment(@CurrentUser() u: AuthUser, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw AppException.validation('Приложите файл');
    return this.anthill.readAttachment(u.tenantId, u, file);
  }

  /**
   * Вопрос — потоком (SSE): status* → delta* → sources | action → done.
   * Разрыв соединения = «Остановить»: набранная часть уже сохранена по мере прихода.
   */
  @Post('sessions/:id/ask')
  async ask(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: AskDto, @Res() res: Response) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    let closed = false;
    res.on('close', () => { closed = true; });
    const send = (event: string, data: unknown) => { if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    try {
      await this.anthill.ask(
        u.tenantId, u, id, dto.question, dto.context ?? null, (e) => send(e.type, e), () => closed,
        dto.skillId ?? null, dto.deep === true, null, dto.attachments ?? [], null, whereNow(dto.screen, dto.phone),
      );
    } catch (e) {
      send('error', { text: e instanceof AppException ? e.message : 'Не удалось получить ответ. Попробуйте снова.' });
    } finally {
      if (!closed) res.end();
    }
  }

  /** #4893, п. 4: «Скачать в Excel» — ответ бота таблицей. */
  @Get('messages/:id/export.xlsx')
  async exportXlsx(@CurrentUser() u: AuthUser, @Param('id') id: string, @Res() res: Response) {
    const f = await this.anthill.exportXlsx(u.tenantId, u.userId, id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
    res.send(f.buffer);
  }

  /** Прогон из нескольких шагов (ТЗ-18): подтвердить все оставшиеся шаги разом. */
  @Post('runs/:id/confirm')
  confirmRun(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.confirmRun(u.tenantId, u, id);
  }

  @Post('runs/:id/reject')
  rejectRun(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.rejectRun(u.tenantId, u, id);
  }

  @Post('actions/:id/confirm')
  confirm(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.confirm(u.tenantId, u, id);
  }

  /** Поправить карточку до «Создать» — ТЗ-6, разд. 62. */
  @Post('actions/:id/edit')
  edit(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: EditDto) {
    return this.anthill.edit(u.tenantId, u, id, dto.patch);
  }

  @Post('actions/:id/reject')
  reject(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.reject(u.tenantId, u, id);
  }

  @Post('actions/:id/undo')
  undo(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.undo(u.tenantId, u, id);
  }

  /** Личные настройки секретаря (ТЗ-18): сводки утром и вечером, каналы, важные люди. */
  @Get('secretary/prefs')
  secretaryPrefs(@CurrentUser() u: AuthUser) {
    return this.briefs.prefs(u.userId);
  }

  @Patch('secretary/prefs')
  saveSecretaryPrefs(@CurrentUser() u: AuthUser, @Body() dto: SecretaryPrefsDto) {
    return this.briefs.savePrefs(u.tenantId, u.userId, dto as any);
  }

  /** «Показать сейчас»: какая сводка придёт — по сегодняшним данным. */
  @Get('secretary/brief/:kind')
  secretaryBrief(@CurrentUser() u: AuthUser, @Param('kind') kind: string) {
    if (kind !== 'morning' && kind !== 'evening') throw AppException.validation('Сводка бывает утренняя или вечерняя');
    return this.anthill.userTz(u.tenantId, u.userId).then((tz) => this.briefs.preview(u.tenantId, u.userId, kind, tz));
  }

  /** Напоминания бота (ТЗ-18): что и когда придёт, отменить. */
  @Get('reminders')
  reminders(@CurrentUser() u: AuthUser) {
    return this.anthill.reminders(u.tenantId, u.userId);
  }

  @Delete('reminders/:id')
  cancelReminder(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.cancelReminder(u.tenantId, u.userId, id);
  }

  @Get('actions')
  actions(@CurrentUser() u: AuthUser) {
    return this.anthill.actions(u.tenantId, u.userId);
  }

  // ── навыки (разд. 16–19) ──

  @Get('skills')
  skills(@CurrentUser() u: AuthUser) {
    return this.anthill.skills(u.tenantId, u.userId);
  }

  @Post('skills')
  addSkill(@CurrentUser() u: AuthUser, @Body() dto: SkillDto) {
    return this.anthill.addSkill(u.tenantId, u.userId, dto);
  }

  @Patch('skills/:id')
  editSkill(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: SkillPatchDto) {
    return this.anthill.editSkill(u.tenantId, u.userId, id, dto);
  }

  /** Чужой навык под себя: общий правит только владелец, а копию — кто угодно. */
  @Post('skills/:id/fork')
  forkSkill(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.forkSkill(u.tenantId, u.userId, id);
  }

  @Delete('skills/:id')
  removeSkill(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.removeSkill(u.tenantId, u.userId, id);
  }

  // ── память (ТЗ-6, разд. 20–21) ──

  @Get('memories')
  memories(@CurrentUser() u: AuthUser) {
    return this.anthill.memories(u.tenantId, u.userId);
  }

  @Post('memories')
  addMemory(@CurrentUser() u: AuthUser, @Body() dto: MemoryDto) {
    return this.anthill.addMemory(u.tenantId, u.userId, dto.type, dto.title, dto.content);
  }

  @Patch('memories/:id')
  editMemory(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: MemoryPatchDto) {
    return this.anthill.updateMemory(u.tenantId, u.userId, id, dto.title, dto.content);
  }

  @Delete('memories/:id')
  forget(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.forget(u.tenantId, u.userId, id);
  }

  // ── регулярные задачи (разд. 15) ──

  @Get('schedules')
  schedules(@CurrentUser() u: AuthUser) {
    return this.anthill.schedules(u.tenantId, u.userId);
  }

  /**
   * #4893, п. 3: предпросмотр регулярной задачи до «Включить» — расписание с поясом и
   * когда будет первый выпуск. Ничего не создаёт.
   */
  @Post('schedules/preview')
  async previewSchedule(@CurrentUser() u: AuthUser, @Body() dto: SchedulePreviewDto) {
    const sched = parseSchedule(dto.schedule);
    if (!sched) throw AppException.validation('Не понял расписание — например, «по будням в 18:00»');
    const tz = await this.repo.userTz(u.tenantId, u.userId);
    return { label: scheduleLabel(sched), firstRun: runLabel(nextRun(sched, new Date(), tz), tz), tz: tz || 'Europe/Moscow' };
  }

  /** #4893, п. 6: запуск сценария каталога и «Популярное в вашей компании». */
  @Post('scenarios/:id/run')
  scenarioRun(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.botStart.scenarioRun(u.tenantId, u.userId, id);
  }

  /**
   * #4893, направление 14: вкладка «Ответы» не пустая — частые вопросы из базы команды
   * (лист «Приложение», #4837). Вопросы, на которые команда ещё не ответила, не показываем.
   */
  @Get('faq')
  async faq(@CurrentUser() u: AuthUser) {
    // #5309: с правками из «Обучения агента»
    return qaMerged(await this.botTexts.effective('qa', u?.tenantId).catch(() => new Map()))
      .filter((e) => !e.handoff && !/^A-28[0-5]$/.test(e.id))
      .map((e) => ({ id: e.id, segment: String(e.segment ?? '').replace(/^\d+\.\s*/, ''), question: e.question, answer: e.answer }));
  }

  /** #4893, п. 10: мои задачи матрицей Эйзенхауэра. */
  @Get('matrix')
  matrix(@CurrentUser() u: AuthUser) {
    return this.botStart.matrix(u.tenantId, u.userId);
  }

  /** #4893, п. 11: что бот сделал за неделю и сколько времени это сэкономило. */
  /** #5118 п. 4: «Что агент сделал за неделю» — блок в «Автопилотах». */
  @Get('agent-week')
  agentWeek(@CurrentUser() u: AuthUser) {
    return this.anthill.agentWeek(u.tenantId, u.userId);
  }

  @Get('week')
  week(@CurrentUser() u: AuthUser) {
    return this.botStart.week(u.tenantId, u.userId);
  }

  @Get('scenarios/popular')
  popular(@CurrentUser() u: AuthUser) {
    return this.botStart.popular(u.tenantId);
  }

  @Post('schedules')
  addSchedule(@CurrentUser() u: AuthUser, @Body() dto: ScheduleDto) {
    return this.anthill.addSchedule(u.tenantId, u, { title: dto.title, instruction: dto.instruction, phrase: dto.schedule });
  }

  /** Пауза, возобновление, правка расписания и текста — одной ручкой. */
  @Patch('schedules/:id')
  patchSchedule(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: SchedulePatchDto) {
    return this.anthill.patchSchedule(u.tenantId, u.userId, id, {
      title: dto.title, instruction: dto.instruction, phrase: dto.schedule, status: dto.status,
    });
  }

  @Delete('schedules/:id')
  removeSchedule(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.anthill.removeSchedule(u.tenantId, u.userId, id);
  }

  @Post('messages/:id/feedback')
  feedback(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: FeedbackDto) {
    return this.anthill.feedback(u.tenantId, u.userId, id, dto.vote, dto.reason ?? null, dto.comment ?? null);
  }
}
