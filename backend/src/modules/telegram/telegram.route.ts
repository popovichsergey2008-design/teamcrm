import { lookup } from 'dns/promises';
import { request } from 'https';
import { connect, TLSSocket } from 'tls';

export const TG_HOST = 'api.telegram.org';
/** Адрес Bot API: прямой путь мимо туннеля. */
export const TG_DIRECT_IP = '149.154.167.220';
/** Первый путь молчит дольше — пробуем второй одновременно с ним. */
const STAGGER_MS = 600;
/** Сколько после сбоя путь стоит вторым. */
const BAD_MS = 60_000;
const PRIVATE = /^(?:10\.|127\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/;

export interface TgReply { status: number; ok: boolean; body: Buffer }
export interface TgRequest { url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs: number }

/**
 * Два пути до Telegram (#5727). С российского сервера api.telegram.org — это контейнер-туннель,
 * и он несколько раз в час замирает на 15–60 секунд: нажатия в боте лежали необработанными, и
 * человек жал кнопку по четыре раза. Прямое соединение в те же секунды работает (замер 30.12),
 * но осенью само терялось в трети попыток — поэтому не «вместо», а «вместе»: соединяемся по
 * первому пути, не ответил за 600 мс — параллельно по второму, кто успел, тот и работает.
 * Подвёл — на минуту становится вторым. Без туннеля (dev, английский сервер) путь один.
 *
 * Соединение на каждый запрос своё: заснувшее в пуле и было тем, что «висит».
 */
export class TelegramRoute {
  private readonly bad = new Map<string, number>();

  constructor(private readonly directIp: string | null = TG_DIRECT_IP, private readonly dial: typeof dialTls = dialTls) {}

  /** Пути по порядку: исправный — первым. */
  async paths(now = Date.now()): Promise<string[]> {
    const ip = await lookup(TG_HOST, { family: 4 }).then((r) => r.address, () => null);
    return this.order(ip, now);
  }

  order(ip: string | null, now = Date.now()): string[] {
    const list = this.directIp && (!ip || PRIVATE.test(ip)) ? [this.directIp, ...(ip ? [ip] : [])] : [ip ?? TG_HOST];
    const isBad = (h: string) => (this.bad.get(h) ?? 0) > now;
    return [...list.filter((h) => !isBad(h)), ...list.filter(isBad)];
  }

  fail(host: string, now = Date.now()): void { this.bad.set(host, now + BAD_MS); }

  /** Первый соединившийся путь; остальные попытки закрываем. */
  async open(paths: string[], timeoutMs: number): Promise<{ socket: TLSSocket; host: string }> {
    return new Promise((resolve, reject) => {
      const live = new Map<string, TLSSocket>();
      const timers: NodeJS.Timeout[] = [];
      let left = paths.length;
      let next = 0;
      let done = false;
      let last: Error = new Error('нет соединения с Telegram');
      const end = (win?: string) => {
        done = true;
        timers.forEach(clearTimeout);
        for (const [h, s] of live) if (h !== win) { s.on('error', () => undefined); s.destroy(); }
      };
      const start = () => {
        if (done || next >= paths.length) return;
        const host = paths[next++];
        const s = this.dial(host);
        live.set(host, s);
        s.once('secureConnect', () => {
          if (done) return;
          // тот, кого ждали первым, не успел — в следующий раз начинаем не с него
          for (const h of live.keys()) if (h !== host) this.fail(h);
          end(host);
          resolve({ socket: s, host });
        });
        s.once('error', (e) => {
          if (done) return;
          last = e; this.fail(host); live.delete(host); left -= 1;
          if (!left) { end(); reject(last); } else start();
        });
        timers.push(setTimeout(start, STAGGER_MS));
      };
      timers.push(setTimeout(() => {
        if (done) return;
        for (const h of live.keys()) this.fail(h);
        end();
        reject(Object.assign(new Error('таймаут соединения с Telegram'), { code: 'TG_TIMEOUT' }));
      }, timeoutMs));
      start();
    });
  }

  async send(r: TgRequest): Promise<TgReply> {
    const until = Date.now() + r.timeoutMs;
    const { socket, host } = await this.open(await this.paths(), r.timeoutMs);
    const url = new URL(r.url);
    return new Promise<TgReply>((resolve, reject) => {
      const fail = (e: Error) => { clearTimeout(timer); this.fail(host); socket.destroy(); reject(e); };
      const timer = setTimeout(() => fail(Object.assign(new Error('таймаут ответа Telegram'), { code: 'TG_TIMEOUT' })), Math.max(1, until - Date.now()));
      const req = request({
        host: TG_HOST, path: `${url.pathname}${url.search}`, method: r.method ?? 'GET', createConnection: () => socket,
        headers: { ...r.headers, ...(r.body !== undefined ? { 'content-length': String(Buffer.byteLength(r.body)) } : {}), connection: 'close' },
      }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('error', fail);
        res.on('end', () => {
          clearTimeout(timer);
          this.bad.delete(host);
          const status = res.statusCode ?? 0;
          resolve({ status, ok: status >= 200 && status < 300, body: Buffer.concat(parts) });
        });
      });
      req.on('error', fail);
      req.end(r.body);
    });
  }
}

function dialTls(host: string): TLSSocket {
  return connect({ host, port: 443, servername: TG_HOST });
}
