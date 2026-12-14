import { Controller, Get, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { randomBytes } from 'crypto';
import { Public } from '../../common/auth/decorators';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';

const SITE = 'qevo.one';
const SITEMAP = `https://${SITE}/sitemap_index.xml`;
/** Один адрес — не чаще раза в 10 минут (п. 5 ТЗ): сверяемся с sitemap раз в 10 минут. */
const EVERY_MS = 10 * 60 * 1000;
const ENDPOINTS = ['https://yandex.com/indexnow', 'https://api.indexnow.org/indexnow'];

/** Адреса и даты из sitemap (Yoast): вложенные карты — следующим заходом. */
export function parseSitemap(xml: string): { loc: string; lastmod: string | null }[] {
  const out: { loc: string; lastmod: string | null }[] = [];
  for (const m of xml.matchAll(/<(url|sitemap)>([\s\S]*?)<\/\1>/g)) {
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(m[2])?.[1];
    if (!loc) continue;
    out.push({ loc: loc.replace(/&amp;/g, '&'), lastmod: /<lastmod>\s*([^<\s]+)\s*<\/lastmod>/.exec(m[2])?.[1] ?? null });
  }
  return out;
}

/**
 * #5082 п. 5 (вариант Б, без плагина): IndexNow для qevo.one — Яндекс узнаёт о новых и
 * изменённых страницах сразу. Сервер сверяет sitemap (Yoast, все страницы WordPress и вне его)
 * раз в 10 минут и отправляет новые и изменённые адреса; код ответа — в журнал (200/202 — принято).
 * Первый проход отправляет все адреса sitemap.
 */
@Injectable()
export class IndexNowService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('IndexNow');
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: DbService) {}

  onModuleInit(): void {
    if (!runsBackground() || process.env.NODE_ENV === 'test' || process.env.INDEXNOW_ENABLED === '0') return;
    const first = setTimeout(() => void this.run(), 3 * 60 * 1000);
    first.unref?.();
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async key(): Promise<string> {
    const row = await this.db.one<{ key: string }>(`SELECT key FROM indexnow_key WHERE id = 1`);
    if (row) return row.key;
    const fresh = randomBytes(16).toString('hex');
    await this.db.query(`INSERT INTO indexnow_key (id, key) VALUES (1, $1) ON CONFLICT (id) DO NOTHING`, [fresh]);
    return (await this.db.one<{ key: string }>(`SELECT key FROM indexnow_key WHERE id = 1`))!.key;
  }

  private async fetchText(url: string): Promise<string> {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'QEVO-IndexNow' } });
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.text();
  }

  async run(): Promise<{ sent: number; status: number[] }> {
    try {
      const index = parseSitemap(await this.fetchText(SITEMAP));
      const urls: { loc: string; lastmod: string | null }[] = [];
      for (const s of index) {
        if (!/sitemap.*\.xml$/.test(s.loc)) { urls.push(s); continue; }
        urls.push(...parseSitemap(await this.fetchText(s.loc)).filter((u) => u.loc.startsWith(`https://${SITE}/`)));
      }
      if (!urls.length) return { sent: 0, status: [] };
      const known = new Map((await this.db.many<{ url: string; lastmod: string | null }>(`SELECT url, lastmod FROM indexnow_urls`)).map((r) => [r.url, r.lastmod]));
      const changed = urls.filter((u) => !known.has(u.loc) || (u.lastmod && known.get(u.loc) !== u.lastmod)).slice(0, 10_000);
      if (!changed.length) return { sent: 0, status: [] };
      const key = await this.key();
      const body = JSON.stringify({ host: SITE, key, keyLocation: `https://${SITE}/${key}.txt`, urlList: changed.map((u) => u.loc) });
      const status: number[] = [];
      for (const ep of ENDPOINTS) {
        try {
          const r = await fetch(ep, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body, signal: AbortSignal.timeout(20_000) });
          status.push(r.status);
        } catch { status.push(0); }
      }
      const ok = status.some((s) => s === 200 || s === 202);
      // принято хотя бы одним — запоминаем; нет — попробуем через 10 минут
      if (ok) {
        for (const u of changed) {
          await this.db.query(
            `INSERT INTO indexnow_urls (url, lastmod, sent_at, last_status) VALUES ($1,$2,now(),$3)
             ON CONFLICT (url) DO UPDATE SET lastmod=$2, sent_at=now(), last_status=$3`, [u.loc, u.lastmod, status[0]]);
        }
      }
      this.log.log(`IndexNow: ${changed.length} адресов, ответы ${ENDPOINTS.map((e, i) => `${new URL(e).host} ${status[i]}`).join(', ')}`);
      return { sent: ok ? changed.length : 0, status };
    } catch (e) {
      this.log.warn(`IndexNow: ${(e as Error).message}`);
      return { sent: 0, status: [] };
    }
  }
}

/** Файл ключа https://qevo.one/<ключ>.txt — nginx отдаёт его отсюда (200, text/plain, внутри — ключ). */
@Controller('public/indexnow')
export class IndexNowController {
  constructor(private readonly svc: IndexNowService) {}

  /** Мимо общего конверта {ok,data}: поисковику нужен файл с одним ключом внутри. */
  @Public()
  @Get(':key')
  async file(@Param('key') key: string, @Res() res: Response): Promise<void> {
    const k = await this.svc.key();
    if (key.replace(/\.txt$/, '') !== k) throw new NotFoundException();
    res.type('text/plain; charset=utf-8').send(k);
  }
}
