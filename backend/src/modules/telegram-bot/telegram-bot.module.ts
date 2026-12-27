import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LeadsModule } from '../leads/leads.module';
import { NlModule } from '../nl/nl.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProjectsModule } from '../projects/projects.module';
import { StandupModule } from '../standup/standup.module';
import { TasksModule } from '../tasks/tasks.module';
import { InvitesModule } from '../team/invites.module';
import { TelegramModule } from '../telegram/telegram.module';
import { UsersModule } from '../users/users.module';
import { TelegramBotController } from './telegram-bot.controller';
import { TelegramBotRepository } from './telegram-bot.repository';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramBotWorkRepository } from './telegram-bot-work.repository';
import { TelegramBotWorkService } from './telegram-bot-work.service';
import { BotRemindersModule } from '../bot-reminders/bot-reminders.module';
import { StickersModule } from '../stickers/stickers.module';
import { CacheModule } from '../../cache/cache.module';
import { CalendarModule } from '../calendar/calendar.module';
import { ChatsModule } from '../chats/chats.module';
import { TelegramBotQuickService } from './telegram-bot-quick.service';
import { TelegramBotDraftService } from './telegram-bot-draft.service';
import { ForecastModule } from '../forecast/forecast.module';
import { TelegramPollingService } from './telegram-polling.service';

/**
 * Telegram-бот QEVO (#4619): диспетчер вебхука, демо, аккаунт в один клик, вход без пароля;
 * этап 4 — рабочий бот команды (задачи из пересылки/голоса, «Принять / Вернуть», 09:30, 4-й день).
 */
@Module({
  imports: [TelegramModule, StandupModule, AuthModule, UsersModule, ProjectsModule, TasksModule, InvitesModule, LeadsModule, NlModule, NotificationsModule,
    // #4997: «напомни…», «идея…» в Telegram — стикер на доску
    StickersModule,
    // #5661: ответы на напоминания бота
    BotRemindersModule,
    // #5574: срок уже созданной задачи меняется тем же путём, что в карточке
    ForecastModule,
    // #5600: событие в календаре и сообщение коллеге из Telegram
    CalendarModule, ChatsModule,
    // #5173: замок лидера опроса Telegram — в Redis
    CacheModule],
  controllers: [TelegramBotController],
  providers: [TelegramBotService, TelegramBotRepository, TelegramBotWorkService, TelegramBotWorkRepository, TelegramBotDraftService, TelegramBotQuickService, TelegramPollingService],
  exports: [TelegramBotWorkService],
})
export class TelegramBotModule {}
