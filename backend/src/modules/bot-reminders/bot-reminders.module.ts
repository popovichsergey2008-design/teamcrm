import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { BotRemindersController } from './bot-reminders.controller';
import { BotReminders } from './bot-reminders.service';

/** Напоминания бота — отдельно от самого бота: на них отвечают и из Telegram (#5661). */
@Module({ imports: [NotificationsModule], controllers: [BotRemindersController], providers: [BotReminders], exports: [BotReminders] })
export class BotRemindersModule {}
