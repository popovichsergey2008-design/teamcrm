import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { HubLibrarianService } from './hub-librarian.service';
import { HubLearningService } from './hub-learning.service';

import { runsBackground } from '../../common/process-role';
/**
 * Тик библиотекаря раз в пять минут — по образцу разбора переписки. Чаще незачем:
 * прогон раз в утро, а пять минут опоздания к 08:00 никто не заметит. Утро проекта
 * занимается строкой в базе, поэтому второй экземпляр API (blue/green) не повторит прогон.
 */
const TICK_MS = 5 * 60_000;

@Injectable()
export class HubLibrarianScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('HubLibrarianTick');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly svc: HubLibrarianService, private readonly learning: HubLearningService) {}

  onModuleInit(): void {
    if (!runsBackground()) return; // фоновая работа — только в главном процессе (common/process-role)
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    // unref: незавершённый таймер не должен держать процесс при остановке
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Проходы не накладываются: модель бывает медленной. */
  async tick(now = new Date()): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    try {
      const n = await this.svc.tick(now);
      if (n) this.log.log(`Инфоцентр: собрано проектов ${n}`);
      // #4801: ТЗ из задач и итоги созвонов — сразу, каждые пять минут
      const fast = await this.svc.fastTick(now).catch((e) => { this.log.warn(`быстрый проход: ${(e as Error).message}`); return 0; });
      if (fast) this.log.log(`Инфоцентр: быстрым проходом добавлено ${fast}`);
      // #5110: вечернее «Что я выучил»
      const learned = await this.learning.tick(now).catch((e) => { this.log.warn(`изучение: ${(e as Error).message}`); return 0; });
      if (learned) this.log.log(`Инфоцентр: изучено файлов ${learned}`);
      return n;
    } catch (e) {
      this.log.error(`проход не удался: ${(e as Error).message}`);
      return 0;
    } finally {
      this.busy = false;
    }
  }
}
