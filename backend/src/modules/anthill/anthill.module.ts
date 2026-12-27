import { TimeTrackingModule } from '../timetracking/timetracking.module';
import { SprintsModule } from '../sprints/sprints.module';
import { FeedModule } from '../feed/feed.module';
import { DecisionQueueModule } from '../decision-queue/decision-queue.module';
import { Module } from '@nestjs/common';
import { ClientsModule } from '../clients/clients.module';
import { AiModule } from '../ai/ai.module';
import { TasksModule } from '../tasks/tasks.module';
import { ChatsModule } from '../chats/chats.module';
import { SearchModule } from '../search/search.module';
import { NlModule } from '../nl/nl.module';
import { AssistantModule } from '../assistant/assistant.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { FilesModule } from '../files/files.module';
import { TaskCardModule } from '../taskcard/taskcard.module';
import { ForecastModule } from '../forecast/forecast.module';
import { CalendarModule } from '../calendar/calendar.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { AnthillController } from './anthill.controller';
import { BotStartService } from './bot-start.service';
import { AnthillRepository } from './anthill.repository';
import { AnthillService } from './anthill.service';
import { AnthillScheduler } from './anthill.scheduler';
import { AnthillAdminService } from './anthill-admin.service';
import { IntegrationCryptoService } from '../integrations/crypto.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { MailboxModule } from '../mailbox/mailbox.module';
import { RadarModule } from '../radar/radar.module';
import { BotDelivery } from './bot-delivery.service';
import { BriefRepository } from './brief.repository';
import { BriefService } from './brief.service';
import { BotRemindersModule } from '../bot-reminders/bot-reminders.module';
import { StickersModule } from '../stickers/stickers.module';
import { BillingModule } from '../billing/billing.module';
import { AccountModule } from '../account/account.module';
import { InvitesModule } from '../team/invites.module';
import { BookingModule } from '../booking/booking.module';
import { MediaModule } from '../media/media.module';
import { AuthModule } from '../auth/auth.module';
import { FocusModule } from '../focus/focus.module';
import { CommitmentsModule } from '../commitments/commitments.module';
import { NavService } from './commands/nav.service';
import { BotPromptsService } from './bot-prompts.service';

/**
 * QEVO Bot — оркестратор над существующими модулями: задачи, чаты, поиск,
 * постановка задач словами, вопросы о делах. Своих данных CRM не заводит.
 */
@Module({
  imports: [
    AiModule, TasksModule, ChatsModule, SearchModule, NlModule, AssistantModule, RealtimeModule,
    FilesModule, TaskCardModule, ForecastModule, CalendarModule,
    // #4997: стикеры — «напомни…», «идея…» бот приклеивает стикером
    StickersModule,
    // #5661: напоминания бота — общие с Telegram ответы «Готово», «Отложить», «Больше не напоминать»
    BotRemindersModule,
    // #5406: отчёт «Время» для вопросов о потраченных часах
    TimeTrackingModule,
    // #5079: «спланируй спринт» и «добавь в спринт»
    SprintsModule,
    // #4890: «ждут вашего решения» — одна очередь на все экраны
    DecisionQueueModule,
    // База знаний: из неё агент отвечает на вопросы о том, как работает сама система.
    KnowledgeModule,
    // Клиенты (ТЗ-17): «что с Acme?», «кто требует внимания»
    ClientsModule,
    // Личные уведомления секретаря (ТЗ-18): ящик, push, Telegram
    NotificationsModule,
    // Личная почта (ТЗ-18): бот разбирает ящик и готовит ответы
    MailboxModule,
    // «Пульс команды» (ТЗ-19): «где главный затык», «кого разгрузить»
    RadarModule,
    // «Новости» (ТЗ-20): «что важного сегодня», «поблагодари Глеба», «создай опрос»
    FeedModule,
    // #5118 волна 1: тариф, рефералка, приглашение, запись по ссылке, гостевая ссылка, пространства
    BillingModule, AccountModule, InvitesModule, BookingModule, MediaModule, AuthModule,
    // #5118 волна 2, п. 6: «Мой день» одной карточкой — тройка дня тем же расчётом, что в «Фокусе»
    FocusModule,
    // #5505: «что я обещал»
    CommitmentsModule,
  ],
  controllers: [AnthillController],
  providers: [AnthillService, AnthillRepository, AnthillScheduler, AnthillAdminService, IntegrationCryptoService, BotDelivery, BriefRepository, BriefService, BotStartService, NavService, BotPromptsService],
  // AnthillRepository наружу: служба заботы заводит агенту сессию под каждый разговор,
  // чтобы первая линия помнила нить, а не отвечала с чистого листа каждый раз.
  // BotPromptsService — #5176: фоновый помощник берёт промпт agent.loops той же версией, что видит консоль обучения
  exports: [AnthillService, AnthillRepository, BotDelivery, BotPromptsService],
})
export class AnthillModule {}
