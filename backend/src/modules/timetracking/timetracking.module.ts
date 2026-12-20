import { Module } from '@nestjs/common';
import { EconomicsModule } from '../economics/economics.module';
import { FocusModule } from '../focus/focus.module';
import { TimeTrackingController } from './timetracking.controller';
import { TimeTrackingService } from './timetracking.service';
import { TimeTrackingRepository } from './timetracking.repository';
import { TimeTrackingScheduler } from './timetracking.scheduler';

@Module({
  imports: [EconomicsModule, FocusModule],
  controllers: [TimeTrackingController],
  providers: [TimeTrackingService, TimeTrackingRepository, TimeTrackingScheduler],
  exports: [TimeTrackingRepository, TimeTrackingService],
})
export class TimeTrackingModule {}
