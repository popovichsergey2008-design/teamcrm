import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TasksModule } from '../tasks/tasks.module';
import { SalesLeadsController } from './sales-leads.controller';
import { SalesLeadsService } from './sales-leads.service';

/** #5268: доска лидов «Продажи QEVO» и приём заявок с сайта и бота. */
@Module({ imports: [TasksModule, AuthModule], controllers: [SalesLeadsController], providers: [SalesLeadsService], exports: [SalesLeadsService] })
export class SalesLeadsModule {}
