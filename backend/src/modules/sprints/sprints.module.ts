import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { TasksModule } from '../tasks/tasks.module';
import { ChatsModule } from '../chats/chats.module';
import { CalendarModule } from '../calendar/calendar.module';
import { ReportsModule } from '../reports/reports.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SprintsController } from './sprints.controller';
import { SprintsService } from './sprints.service';
import { SprintsAiService } from './sprints-ai.service';
import { SprintsScrumService } from './sprints-scrum.service';
import { SprintsReportService } from './sprints-report.service';
import { SprintsScheduler } from './sprints.scheduler';

/** #5079 спринты и #5078 режим Scrum. */
@Module({
  imports: [ProjectsModule, TasksModule, ChatsModule, CalendarModule, ReportsModule, NotificationsModule],
  controllers: [SprintsController],
  providers: [SprintsService, SprintsAiService, SprintsScrumService, SprintsReportService, SprintsScheduler],
  exports: [SprintsService, SprintsAiService],
})
export class SprintsModule {}
