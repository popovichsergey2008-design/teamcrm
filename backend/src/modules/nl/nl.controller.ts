import { Body, Controller, Get, Logger, Param, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { AiService } from '../ai/ai.service';
import { NlService } from './nl.service';
import { VoiceService } from './voice.service';
import { BatchService } from './batch.service';
import { AutoConfirmService } from './auto-confirm.service';
import { isShortCommand, NL_MID_ON } from './fast-path';
import { isHallucination } from '../ai/stt-hallucinations';
import { DiagService } from '../diagnostics/diag.service';

class ParseDto {
  @IsString() @MaxLength(2000) text!: string;
  /** Открытая доска: задачу почти всегда ставят в проект, на который человек смотрит. */
  @IsOptional() @IsString() @MaxLength(32) currentProjectId?: string;
  /**
   * ТЗ-31: откуда этот проект. board — человек на этой доске (сильный сигнал);
   * last — просто последняя открытая доска (слабый: недавнее, а не обстановка).
   */
  @IsOptional() @IsIn(['board', 'last']) currentKind?: 'board' | 'last';
  /** #4615: автоматическая постановка — проект, руководитель отдела и теги без вопросов. */
  @IsOptional() @IsBoolean() auto?: boolean;
}
class ParseEventDto {
  @IsString() @MaxLength(2000) text!: string;
  /** Местное «сейчас» клиента: «завтра в 15» — это его завтра, а не серверное. */
  @IsOptional() @IsString() @MaxLength(32) now?: string;
}
class SuggestDto {
  @IsString() @MaxLength(255) title!: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsString() projectId?: string;
}

class TitleDto {
  @IsString() @MaxLength(20000) description!: string;
}

class AutoAssignDto {
  @IsString() @MaxLength(255) title!: string;
  @IsOptional() @IsString() @MaxLength(8000) description?: string;
  @IsOptional() @IsString() projectId?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) directions?: string[];
}

class BatchDto {
  @IsArray() @ArrayMaxSize(10) drafts!: { intent?: string; task?: Record<string, unknown> }[];
  @IsOptional() @IsIn(['text', 'voice']) sourceType?: string;
  @IsOptional() @IsString() @MaxLength(4000) sourceText?: string;
  /** Ключ запроса от клиента: тот же ключ — тот же пакет, а не дубли. */
  @IsOptional() @IsString() @MaxLength(64) clientRequestId?: string;
}

class RetryItemDto {
  @IsOptional() task?: Record<string, unknown>;
}

/** #4665: форма «Новая задача», заполненная голосом, просит подтверждение после создания. */
class ConfirmLaterDto {
  @IsString() @MaxLength(20) taskId!: string;
}

class ApplyDto {
  @IsIn(['create_task', 'create_deal', 'none']) intent!: 'create_task' | 'create_deal' | 'none';
  @IsOptional() @IsObject() task?: Record<string, unknown>;
  @IsOptional() @IsObject() deal?: Record<string, unknown>;
}

/** NL-команда / Zero-UI: текст → черновик → подтверждение → создание. Внутренние роли (не client). */
@ApiTags('nl')
@ApiBearerAuth()
@Controller('nl')
@Roles('owner', 'manager', 'member')
export class NlController {
  constructor(
    private readonly nl: NlService,
    private readonly ai: AiService,
    private readonly voice: VoiceService,
    private readonly batches: BatchService,
    private readonly autoConfirm: AutoConfirmService,
    private readonly diag: DiagService,
  ) {}

  private readonly log = new Logger('NlVoice');

  /** Голосовая команда: запись из браузера (multipart 'audio') → Whisper → текст (дальше обычный /parse). */
  @Post('transcribe')
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: 25 * 1024 * 1024 } }))
  async transcribe(@CurrentUser() u: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file?.buffer?.length) throw AppException.validation('Аудио не получено');
    const name = file.originalname || 'audio.webm';
    const started = Date.now();
    /*
      #5478: распознавать нечем — говорим почему, а не «не распознано». Своего ключа у
      пространств обычно нет, они живут на общем ключе с лимитом 1 млн токенов в месяц;
      кончился лимит — общий ключ не выдаётся, это и есть частая причина. Совсем без
      ключа — только если ИИ выключен в консоли владельца или общего ключа на сервере нет.
    */
    if (!(await this.ai.hasSpeech(u.tenantId))) {
      const reason = (await this.ai.limitExhausted(u.tenantId)) ? 'limit' as const : 'no_key' as const;
      this.noteEmpty(u, file.buffer.length, reason, started);
      return { text: '', reason };
    }
    // словарь компании: без него названия и имена латиницей превращаются в похожие
    // по звучанию русские слова — «QEVO» в «Тим Сирей», «Boris» в «Борисом»
    const hint = await this.nl.speechHint(u.tenantId).catch(() => undefined);
    const clean = (t: string | undefined) => {
      const text = (t || '').trim();
      // «Продолжение следует…» на тишине — не речь человека
      return text.length <= 40 && isHallucination({ start: 0, end: 0, text }) ? '' : text;
    };
    // #4666: короткая фраза — быстрой моделью распознавания (не принята — whisper-1)
    let text = clean(await this.ai.transcribeAudio(u.tenantId, file.buffer, name, hint, {
      fast: file.buffer.length <= 1024 * 1024,
    }));
    /*
      #5478: пусто при живом ключе — быстрая модель вернула пустоту, или фильтр счёл ответ
      эхом словаря-подсказки. Второй заход — whisper-1 без подсказки: эха там не бывает.
      Человеку повторять фразу из-за капризов модели незачем.
    */
    let retried = false;
    if (!text) {
      retried = true;
      text = clean(await this.ai.transcribeAudio(u.tenantId, file.buffer, name, undefined, {}).catch((e) => {
        if (e instanceof AppException) throw e;
        return '';
      }));
    }
    if (!text) {
      this.noteEmpty(u, file.buffer.length, 'empty', started, retried);
      return { text: '', reason: 'empty' as const };
    }
    return { text };
  }

  /** #5478: каждое «не распознано» — в журнал, чтобы видеть такие случаи, а не узнавать со скриншота. */
  private noteEmpty(u: AuthUser, bytes: number, reason: 'no_key' | 'limit' | 'empty', started: number, retried = false) {
    this.log.warn(`распознавание пусто: tenant ${u.tenantId}, ${reason}, ${Math.round(bytes / 1024)} КБ, ${Date.now() - started} мс${retried ? ', после повтора whisper-1' : ''}`);
    this.diag.write({ tenantId: u.tenantId, userId: u.userId, scope: 'app', side: 'server', event: 'stt_empty', data: { reason, bytes, ms: Date.now() - started, retried } });
  }

  /**
   * Длинная надиктовка: принимаем запись и разбираем в фоне.
   *
   * Отдельно от `transcribe`, который отвечает текстом сразу: короткую фразу ждать
   * не надо, а пятиминутная запись не должна зависеть от таймаутов по пути.
   */
  @Post('voice')
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: 64 * 1024 * 1024 } }))
  voiceStart(
    @CurrentUser() u: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
    @Body('currentProjectId') currentProjectId?: string,
    /** #4666: окно в авто-режиме — черновики сразу с автозаполнением, без второго разбора. */
    @Body('auto') auto?: string,
  ) {
    if (!file) throw AppException.validation('Аудио не получено');
    return this.voice.accept(u.tenantId, u.userId, file, currentProjectId ?? null, { auto: auto === '1' || auto === 'true' });
  }

  /** Как идут дела с записью: расшифровка, разбор, готово или ошибка с причиной. */
  @Get('voice/:id')
  voiceStatus(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.voice.status(u.tenantId, u.userId, id);
  }

  /** Повторить обработку сохранённой записи — не заставляя диктовать заново. */
  @Post('voice/:id/retry')
  voiceRetry(
    @CurrentUser() u: AuthUser,
    @Param('id') id: string,
    @Body('currentProjectId') currentProjectId?: string,
  ) {
    return this.voice.retry(u.tenantId, u.userId, id, currentProjectId ?? null);
  }

  @Post('parse')
  parse(@CurrentUser() u: AuthUser, @Body() dto: ParseDto) {
    return this.nl.parse(u.tenantId, u.userId, dto.text, dto.currentProjectId ?? null, null, { currentKind: dto.currentKind, fast: isShortCommand(dto.text), mid: NL_MID_ON });
  }

  /**
   * Набранная команда с НЕСКОЛЬКИМИ поручениями → список черновиков.
   *
   * То же, что делает длинная надиктовка, только для текста: «Глебу форму, Юре
   * страницу, Алине тексты» из быстрой команды раньше сворачивалось в одну задачу.
   * Одно поручение — один черновик, как и прежде.
   */
  @Post('parse-many')
  parseMany(@CurrentUser() u: AuthUser, @Body() dto: ParseDto) {
    // #4666: короткая фраза — быстрый путь (одна задача, быстрая модель с потолком, теги параллельно)
    return this.nl.parseMany(u.tenantId, u.userId, dto.text, dto.currentProjectId ?? null, {
      currentKind: dto.currentKind, auto: dto.auto === true, fast: isShortCommand(dto.text), mid: NL_MID_ON,
    });
  }

  /** Надиктованная встреча → заполненный черновик события (ничего не создаёт). */
  @Post('parse-event')
  parseEvent(@CurrentUser() u: AuthUser, @Body() dto: ParseEventDto) {
    return this.nl.parseEvent(u.tenantId, dto.text, dto.now);
  }

  /*
    Пакет задач из одной команды (ТЗ-10, этап 2).

    Одна операция вместо десяти отдельных: у результата есть номер и адрес, по
    которому его можно открыть снова — после перезагрузки, завтра, по ссылке.
    `Idempotency-Key` в заголовке закрывает повтор после обрыва связи, а
    `clientRequestId` в теле — повтор с другого устройства тем же человеком.
  */
  @Post('batches')
  createBatch(@CurrentUser() u: AuthUser, @Body() dto: BatchDto) {
    return this.batches.create(u.tenantId, u.userId, {
      drafts: dto.drafts, sourceType: dto.sourceType, sourceText: dto.sourceText, clientRequestId: dto.clientRequestId,
    });
  }

  @Get('batches/:id')
  batch(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.batches.view(u.tenantId, id);
  }

  /** Повторить одну упавшую задачу пакета — успешные не трогаем. */
  @Post('batches/:id/items/:itemId/retry')
  retryItem(
    @CurrentUser() u: AuthUser, @Param('id') id: string, @Param('itemId') itemId: string,
    @Body() dto: RetryItemDto,
  ) {
    return this.batches.retry(u.tenantId, u.userId, id, itemId, dto?.task);
  }

  /**
   * «Подобрать исполнителя» для обычной задачи: отдел, направление и кандидат.
   * Ничего не создаёт и не меняет — только советует (ТЗ-10).
   */
  /**
   * Автоподбор без модели: направления по словам и исполнитель по ним (задачи #1295,
   * #1363). Бесплатный, поэтому форма зовёт его на лету.
   */
  @Post('auto-assign')
  autoAssign(@CurrentUser() u: AuthUser, @Body() dto: AutoAssignDto) {
    return this.nl.autoAssign(u.tenantId, dto, u.userId);
  }

  /** #4699: название задачи по описанию — когда поле «Название» оставили пустым. */
  @Post('title')
  suggestTitle(@CurrentUser() u: AuthUser, @Body() dto: TitleDto) {
    return this.nl.suggestTitle(u.tenantId, dto.description);
  }

  @Post('suggest-assignee')
  suggestAssignee(@CurrentUser() u: AuthUser, @Body() dto: SuggestDto) {
    return this.nl.suggestAssignee(u.tenantId, dto, u.userId);
  }

  @Post('apply')
  apply(@CurrentUser() u: AuthUser, @Body() dto: ApplyDto) {
    return this.nl.apply(u.tenantId, u.userId, dto, { interactive: true });
  }

  /**
   * Голос в форме «Новая задача» (#4618 → #4665): поля заполнила модель, задачу создала
   * обычная ручка задач — через 30 секунд «Задача поставлена от вас». Только своя
   * задача, созданная только что.
   */
  @Post('confirm-later')
  confirmLater(@CurrentUser() u: AuthUser, @Body() dto: ConfirmLaterDto) {
    if (!/^\d{1,18}$/.test(dto.taskId)) throw AppException.validation('Неверный номер задачи');
    return this.autoConfirm.scheduleOwn(u.tenantId, u.userId, dto.taskId, 'form_voice');
  }

  /** #5271 п. 2: «Ок» под сообщением бота «Задача поставлена от вас» и в строке «Входящих». */
  @Post('auto-confirm/:taskId/ok')
  confirmOk(@CurrentUser() u: AuthUser, @Param('taskId') taskId: string) {
    if (!/^\d{1,18}$/.test(taskId)) throw AppException.validation('Неверный номер задачи');
    return this.autoConfirm.confirmOwn(u.tenantId, u.userId, taskId);
  }
}
