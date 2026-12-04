import { Module } from '@nestjs/common';
import { RealtimeModule } from '../realtime/realtime.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { NlModule } from '../nl/nl.module';
import { ChatsController } from './chats.controller';
import { ChatsRepository } from './chats.repository';
import { ChatsService } from './chats.service';
import { RemindersScheduler } from './reminders.scheduler';
import { ChatsAiService } from './chats-ai.service';
import { CustomResponsesService } from './custom-responses.service';
import { ScheduledRepository } from './scheduled.repository';
import { ScheduledMessagesScheduler } from './scheduled.scheduler';
import { ChatTaskDraftService } from './chat-task-draft.service';
import { ChatTaskDraftRepository } from './chat-task-draft.repository';
import { ChatTranslateService } from './chat-translate.service';
import { AiModule } from '../ai/ai.module';

/**
 * Этап 6, М1 — мессенджер команды: личные диалоги, группы, чаты проектов.
 * ТЗ-3: треды, реакции, закрепления, сохранённое, напоминания, упоминания.
 *
 * NotificationsModule нужен ради Telegram: напоминание, пришедшее в закрытую вкладку,
 * не напомнило ни о чём.
 */
@Module({
  imports: [RealtimeModule, NotificationsModule, NlModule, AiModule],
  controllers: [ChatsController],
  providers: [
    ChatsService, ChatsRepository, RemindersScheduler, ChatsAiService, CustomResponsesService,
    ScheduledRepository, ScheduledMessagesScheduler,
    ChatTaskDraftService, ChatTaskDraftRepository,
    ChatTranslateService,
  ],
  /*
    ChatsRepository наружу нужен разбору переписки (ТЗ-12): бот пишет вопрос в чат.
    Отдаём именно репозиторий, а не службу, — службы связались бы в круг.
  */
  exports: [ChatsService, CustomResponsesService, ChatsRepository],
})
export class ChatsModule {}
