import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { runsBackground } from '../../common/process-role';
import { TimeTrackingService } from './timetracking.service';

/** #5406, п. 7: таймер идёт дольше рабочего дня — одно напоминание «таймер всё ещё идёт». */
@Injectable()
export class TimeTrackingScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TimerReminder');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly service: TimeTrackingService) {}

  onModuleInit(): void {
    if (!runsBackground()) return;
    this.timer = setInterval(() => void this.tick(), 10 * 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    // #5421 п. 7: сначала останавливаем идущие дольше 10 часов, потом напоминаем про остальные
    try { await this.service.autoStopLongTimers(); return await this.service.remindLongTimers(); } catch (e) { this.log.warn(`проход не удался: ${(e as Error).message}`); return 0; } finally { this.busy = false; }
  }
}
