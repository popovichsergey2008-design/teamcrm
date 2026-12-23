import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TasksModule } from '../tasks/tasks.module';
import { TelegramModule } from '../telegram/telegram.module';
import { LeadAlertsService } from './lead-alerts.service';
import { LeadTelegramService } from './lead-telegram.service';
import { SalesLeadsController } from './sales-leads.controller';
import { SalesLeadsService } from './sales-leads.service';

/** #5268: доска лидов «Продажи QEVO» и приём заявок с сайта и бота. */
@Module({ imports: [TasksModule, AuthModule, TelegramModule], controllers: [SalesLeadsController], providers: [SalesLeadsService, LeadAlertsService, LeadTelegramService], exports: [SalesLeadsService] })
export class SalesLeadsModule {}
