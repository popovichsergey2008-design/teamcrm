import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { checkUrl, isPrivateIp, UnsafeUrlError } from '../../common/net/safe-fetch';
import { CLOSED_PASSWORD } from './link-rules';

const SHOT_TIMEOUT_MS = 25_000;

/**
 * Можно ли браузеру идти по этому адресу.
 *
 * Проверка та же, что у `safeFetch` (ТЗ-33), но здесь запросы делает не наш код, а
 * Chromium — свой `lookup` ему не подсунешь. Поэтому каждый запрос страницы
 * (документ, перенаправление, картинка, скрипт) перехватываем и пускаем, только если
 * ссылка обычная, а ВСЕ адреса имени — внешние. Остаётся окно в миллисекунды между
 * нашей проверкой и соединением браузера (DNS rebinding) — его закрывает `lookNow`: смотрит,
 * с какого адреса ответ пришёл на самом деле, и внутренний выбрасывает (#5758).
 */
export async function urlAllowed(raw: string, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<boolean> {
  if (raw.startsWith('data:') || raw === 'about:blank') return true;
  let u: URL;
  try { u = checkUrl(raw); } catch { return false; }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return !isPrivateIp(host);
  try {
    const addrs = await resolve(host);
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a));
  } catch {
    return false;
  }
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

/** Счётчики посещений: наш заход не должен попадать в статистику чужого сайта. */
const COUNTERS = /(^|\.)(mc\.yandex\.(?:ru|com)|google-analytics\.com|googletagmanager\.com|top-fwz1\.mail\.ru|counter\.yadro\.ru|connect\.facebook\.net)$/i;
const PC = { width: 1280, height: 800, deviceScaleFactor: 1 };
const PHONE = { width: 390, height: 844, deviceScaleFactor: 1.5, isMobile: true, hasTouch: true };
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
/** Высота одной части снимка: выше — рулон, на котором модель и человек не разберут текста. */
const PART_HEIGHT = 1800;
/** Весь заход на страницу — не дольше: очередь снимков общая. */
const LOOK_TIMEOUT_MS = 70_000;
const MAX_TEXT = 60_000;

export interface PageShotPart { view: 'pc' | 'phone'; part: number; total: number; jpeg: Buffer }
export type PageLook = { finalUrl: string; status: number; title: string; text: string; password: boolean; shots: PageShotPart[] };

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Страница сайта глазами системы (#4657, #5758): снимки с компьютера и телефона и её текст.
 * Тот же Chromium, что печатает PDF-отчёты; поднимаем на заход и сразу закрываем — память
 * контейнера нужна созвонам. Только смотрим: не нажимаем, не заполняем, не входим.
 */
@Injectable()
export class PageShooter {
  private readonly log = new Logger('PageShot');
  private busy: Promise<unknown> = Promise.resolve();

  constructor(private readonly config: ConfigService) {}

  /**
   * `stamp` — подпись на снимке (дата), адрес добавится сам. `worth` решает по тексту, стоит ли
   * снимать: у страницы под паролем картинка формы входа не нужна.
   */
  look(url: string, o: { stamp: string; pcParts: number; worth?: (p: Omit<PageLook, 'shots'>) => boolean }): Promise<PageLook | { error: string }> {
    // строго по одному: два Chromium разом — сотни мегабайт сверх созвонов
    const run = this.busy.then(() => this.lookNow(url, o), () => this.lookNow(url, o));
    this.busy = run.catch(() => undefined);
    return run;
  }

  private async lookNow(url: string, o: { stamp: string; pcParts: number; worth?: (p: Omit<PageLook, 'shots'>) => boolean }): Promise<PageLook | { error: string }> {
    try { checkUrl(url); } catch (e) { return { error: (e as Error).message }; }
    if (!(await urlAllowed(url))) return { error: 'Адрес ведёт во внутреннюю сеть — не открываем' };

    let puppeteer: typeof import('puppeteer-core');
    try { puppeteer = await import('puppeteer-core'); } catch { return { error: 'Браузер для снимков недоступен' }; }
    const executablePath = this.config.get<string>('CHROMIUM_PATH') || '/usr/bin/chromium';
    let browser: import('puppeteer-core').Browser | null = null;
    let stop: NodeJS.Timeout | null = null;
    try {
      browser = await puppeteer.launch({
        executablePath,
        headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none', '--lang=ru-RU'],
        timeout: SHOT_TIMEOUT_MS,
      });
      const b = browser;
      stop = setTimeout(() => { void b.close().catch(() => undefined); }, LOOK_TIMEOUT_MS);
      stop.unref?.();
      const guard = { inner: false };
      const page = await this.open(b, guard);
      await page.setViewport(PC);
      const status = await this.goto(page, url);
      const finalUrl = page.url();
      if (!finalUrl.startsWith('http')) return { error: 'Страница не открылась' };
      await this.settle(page);
      const info = await page.evaluate((max: number) => ({
        title: document.title.slice(0, 200), text: (document.body?.innerText ?? '').slice(0, max),
        password: !!document.querySelector('input[type="password"]'),
      }), MAX_TEXT);
      if (guard.inner) return { error: 'Адрес ведёт во внутреннюю сеть — не открываем' };
      const seen = { finalUrl, status, ...info };
      if (o.worth && !o.worth(seen)) return { ...seen, shots: [] };

      const shots = await this.parts(b, page, 'pc', PC, o.pcParts, `${o.stamp} · ${finalUrl}`);
      // телефон — отдельным заходом: многие сайты отдают ему другую вёрстку
      const phone = await this.open(b, guard);
      await phone.setUserAgent(PHONE_UA);
      await phone.setViewport(PHONE);
      try {
        await this.goto(phone, url);
        await this.settle(phone);
        shots.push(...await this.parts(b, phone, 'phone', PHONE, 1, `${o.stamp} · телефон · ${phone.url()}`));
      } catch (e) { this.log.warn(`снимок с телефона ${url}: ${(e as Error).message}`); }
      if (guard.inner) return { error: 'Адрес ведёт во внутреннюю сеть — не открываем' };
      return { ...seen, shots };
    } catch (e) {
      const msg = e instanceof UnsafeUrlError ? e.message
        : /AUTH_CREDENTIALS/.test((e as Error).message) ? CLOSED_PASSWORD : 'Страница не открылась';
      this.log.warn(`снимок ${url}: ${(e as Error).message}`);
      return { error: msg };
    } finally {
      if (stop) clearTimeout(stop);
      await browser?.close().catch(() => undefined);
    }
  }

  private async open(b: import('puppeteer-core').Browser, guard: { inner: boolean }) {
    const page = await b.newPage();
    page.on('response', (res) => {
      const ip = res.remoteAddress().ip?.replace(/^\[|\]$/g, '');
      if (ip && isPrivateIp(ip)) guard.inner = true;
    });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      let counter = false;
      try { counter = COUNTERS.test(new URL(req.url()).hostname); } catch { /* data: и подобное */ }
      if (counter) { void req.abort('blockedbyclient').catch(() => undefined); return; }
      void urlAllowed(req.url())
        .then((ok) => (ok ? req.continue() : req.abort('blockedbyclient')))
        .catch(() => req.abort('blockedbyclient').catch(() => undefined));
    });
    // загрузки файлов, всплывающие окна и диалоги снимку не нужны
    page.on('dialog', (d) => { void d.dismiss().catch(() => undefined); });
    return page;
  }

  private async goto(page: import('puppeteer-core').Page, url: string): Promise<number> {
    const res = await page.goto(url, { waitUntil: 'networkidle2', timeout: SHOT_TIMEOUT_MS }).catch((e: Error) => {
      // сеть не утихла (вечный опрос, чат-виджет) — смотрим то, что успело загрузиться
      if (/timeout/i.test(e.message)) return null;
      throw e;
    });
    return res?.status() ?? 200;
  }

  /** Прокрутить страницу: ленивые картинки и блоки «появляются при прокрутке» иначе пустые. */
  private async settle(page: import('puppeteer-core').Page): Promise<void> {
    await page.evaluate(async () => {
      for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 12_000); y += 700) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 80));
      }
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 250));
    }).catch(() => undefined);
  }

  private async parts(
    b: import('puppeteer-core').Browser, page: import('puppeteer-core').Page, view: 'pc' | 'phone', vp: { width: number; height: number }, max: number, stamp: string,
  ): Promise<PageShotPart[]> {
    const height = Math.max(Number(await page.evaluate(() => document.documentElement.scrollHeight).catch(() => vp.height)) || vp.height, vp.height);
    const step = view === 'phone' ? 2000 : PART_HEIGHT;
    const total = Math.min(Math.max(1, Math.ceil(height / step)), max);
    const out: PageShotPart[] = [];
    for (let i = 0; i < total; i++) {
      const h = Math.min(step, height - i * step);
      const raw = await page.screenshot({ type: 'jpeg', quality: 80, clip: { x: 0, y: i * step, width: vp.width, height: h }, captureBeyondViewport: true });
      out.push({ view, part: i + 1, total, jpeg: await this.stamped(b, Buffer.from(raw), vp.width, h, total > 1 ? `${stamp} · часть ${i + 1} из ${total}` : stamp) });
    }
    return out;
  }

  /** Полоса с датой и адресом над снимком — отдельной страницей: вёрстку сайта не трогаем. */
  private async stamped(b: import('puppeteer-core').Browser, jpeg: Buffer, width: number, height: number, text: string): Promise<Buffer> {
    const page = await b.newPage();
    try {
      const bar = 30;
      await page.setViewport({ width, height: 200, deviceScaleFactor: width < 500 ? 1.5 : 1 });
      await page.setContent(`<body style="margin:0;background:#fff"><div style="height:${bar}px;line-height:${bar}px;padding:0 10px;background:#111827;color:#fff;font:${width < 500 ? 11 : 14}px Inter,'DejaVu Sans',sans-serif;line-height:${bar}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(text)}</div><img style="display:block;width:${width}px;height:${height}px" src="data:image/jpeg;base64,${jpeg.toString('base64')}"></body>`, { waitUntil: 'load' });
      return Buffer.from(await page.screenshot({ type: 'jpeg', quality: 82, clip: { x: 0, y: 0, width, height: height + bar }, captureBeyondViewport: true }));
    } catch { return jpeg; } finally { await page.close().catch(() => undefined); }
  }
}
