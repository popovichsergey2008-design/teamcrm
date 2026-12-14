import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { runsBackground } from '../../common/process-role';
import { sharedSecret } from '../shared-secrets/secrets-registry';
import { PartnersService } from './partners.service';

/** Счётчик Метрики qevo.one и app.qevo.one. */
export const METRIKA_COUNTER = 113818325;
/** Метрика принимает конверсии по визитам не старше 21 дня — грузим каждый час. */
const EVERY_MS = 60 * 60 * 1000;

/**
 * #5080 п. 1c-4: офлайн-конверсии в Метрику по yclid — регистрации (registration_complete) и
 * созданные пространства (team_created). Директ видит регистрации, даже если человек не нажал
 * «Принять» в приложении. ClientID не храним — только yclid из ссылки рекламы.
 * Токен Метрики — «Ключи» в консоли владельца (METRIKA_OAUTH_TOKEN); нет токена — ждём, ничего не теряется:
 * неотправленное помечено и уйдёт после появления токена (пока визиту меньше 21 дня).
 */
@Injectable()
export class OfflineConversionsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('OfflineConv');
  private timer: NodeJS.Timeout | null = null;
  /** Итог последней загрузки — для консоли. */
  last: { at: string; sent: number; status: string } | null = null;

  constructor(private readonly partners: PartnersService) {}

  onModuleInit(): void {
    if (!runsBackground() || process.env.NODE_ENV === 'test') return;
    const first = setTimeout(() => void this.upload(), 5 * 60 * 1000);
    first.unref?.();
    this.timer = setInterval(() => void this.upload(), EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async upload(): Promise<{ sent: number; status: string }> {
    const token = sharedSecret('METRIKA_OAUTH_TOKEN');
    const rows = await this.partners.offlineRows(21, true).catch(() => []);
    if (!rows.length) return this.done(0, 'нечего отправлять');
    if (!token) return this.done(0, `ждёт токена Метрики: к отправке ${rows.length}`);
    const csv = ['Yclid,Target,DateTime', ...rows.map((r) => `${r.yclid},${r.target},${r.ts}`)].join('\n') + '\n';
    const fd = new FormData();
    fd.append('file', new Blob([csv], { type: 'text/csv' }), 'qevo-offline.csv');
    try {
      const res = await fetch(`https://api-metrika.yandex.net/management/v1/counter/${METRIKA_COUNTER}/offline_conversions/upload?client_id_type=YCLID`, {
        method: 'POST', headers: { Authorization: `OAuth ${token}` }, body: fd, signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (!res.ok) return this.done(0, `Метрика ответила ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
      await this.partners.markOfflineSent(rows.map((r) => r.id));
      return this.done(rows.length, 'отправлено');
    } catch (e) {
      return this.done(0, `сеть: ${(e as Error).message}`);
    }
  }

  private done(sent: number, status: string) {
    this.last = { at: new Date().toISOString(), sent, status };
    if (sent || !/нечего/.test(status)) this.log.log(`офлайн-конверсии: ${status}${sent ? ` (${sent})` : ''}`);
    return { sent, status };
  }
}
