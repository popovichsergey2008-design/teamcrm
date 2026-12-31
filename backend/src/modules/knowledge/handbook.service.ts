import { onCompanyReferralLive, pickReferralText } from '../billing/company-referral';
import { Optional, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { readdir, readFile } from 'fs/promises';
import { join } from 'path';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { serverIsEn } from '../../common/time/human';
import { usdPrices } from '../support/qa-base';
import { DbService } from '../../database/db.service';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeRepository } from './knowledge.repository';

import { runsBackground } from '../../common/process-role';
/** Приставка к названию регламента: по ней справочник видно среди своих документов. */
const PREFIX = 'Справочник QEVO · ';
/** Пауза после старта: выкладка не должна ждать индексации справочника. */
const BOOT_DELAY_MS = 30_000;
/** Как часто сверяться потом: организации заводятся и после выкладки. */
const SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
/**
 * #4837 (17.11): новое пространство — справочник в течение минуты. Раньше он грузился
 * при первом обращении в службу заботы или общей сверкой раз в 6 часов, и QEVO Bot в
 * только что созданном пространстве отвечал «в справочнике нет» и угадывал пути.
 */
const NEW_EVERY_MS = 60 * 1000;

/**
 * Справочник по системе — то, из чего отвечает помощник в службе заботы.
 *
 * Документация лежит рядом с кодом (`backend/handbook/*.md`) и оттуда же загружается
 * в базу знаний обычными регламентами. Почему так:
 *
 * 1. Правится там же, где меняется поведение: раздел переписали — справочник правится
 *    тем же коммитом, а не через полгода «когда дойдут руки».
 * 2. Никакого отдельного хранилища для ИИ: тот же pgvector, тот же поиск, те же права.
 *    Помощник службы заботы и QEVO Bot в чате читают ОДИН источник — иначе получаются
 *    две головы с разными знаниями.
 * 3. Держится в актуальном состоянии сам: после выкладки разделы, текст которых
 *    изменился, перезагружаются и переиндексируются. Кнопка в разделе остаётся — но
 *    как способ не ждать, а не как обязанность о ней помнить.
 *
 * Сверяем ТЕКСТ, а не дату файла: выкладка переписывает файлы целиком, и по времени
 * правки справочник «устаревал» бы при каждом релизе, впустую гоняя эмбеддинги.
 */
@Injectable()
export class HandbookService implements OnModuleInit {
  private readonly log = new Logger('Handbook');
  /**
   * `dist/modules/knowledge` → `/app`, `src/modules/knowledge` → `backend/`.
   * Глубина одинаковая, поэтому путь один и тот же в разработке и на сервере.
   */
  private readonly dir = join(__dirname, '..', '..', '..', 'handbook');

  constructor(
    private readonly db: DbService,
    private readonly knowledge: KnowledgeService,
    private readonly kRepo: KnowledgeRepository,
    @Optional() private readonly botTexts?: BotTextsService,
  ) {}

  onModuleInit(): void {
    if (!runsBackground()) return; // фоновая работа — только в главном процессе (common/process-role)
    const first = setTimeout(() => void this.syncAll(), BOOT_DELAY_MS);
    first.unref?.(); // не держим процесс в тестах и консольных запусках
    // Организации заводятся и между выкладками: без повтора у новой компании
    // помощник до следующего релиза отвечал бы «не нашёл» на любой вопрос о системе.
    const every = setInterval(() => void this.syncAll(), SYNC_EVERY_MS);
    every.unref?.();
    const fresh = setInterval(() => void this.syncNew(), NEW_EVERY_MS);
    fresh.unref?.();
    onCompanyReferralLive(() => { const t = setTimeout(() => void this.syncAll(), 1000); t.unref?.(); });
  }

  /**
   * Убедиться, что у организации есть справочник — до того, как он понадобится.
   *
   * Зовётся при первом обращении в службу заботы: новая компания спрашивает «как
   * создать задачу» в первые же дни, а ждать общей сверки полдня — значит встретить
   * её отказом. Ничего не делает, если справочник уже загружен.
   */
  async ensure(tenantId: string): Promise<void> {
    try {
      const row = await this.db.one<{ n: string }>(
        `SELECT count(*)::text AS n FROM regulations WHERE tenant_id=$1 AND title LIKE $2`,
        [tenantId, `${PREFIX}%`],
      );
      if (Number(row?.n ?? 0) > 0) return;
      const owner = await this.db.one<{ id: string }>(
        `SELECT u.id::text FROM users u JOIN roles r ON r.id = u.role_id
          WHERE u.tenant_id=$1 AND r.code='owner' AND u.is_active ORDER BY u.id LIMIT 1`,
        [tenantId],
      );
      if (owner) await this.load(tenantId, owner.id);
    } catch (e) {
      this.log.warn(`справочник для организации ${tenantId}: ${(e as Error).message}`);
    }
  }

  /**
   * Разделы справочника: с диска, поверх — правки из «Обучения агента» (#5309, п. 3): активная
   * версия для всех, версия песочницы — у пространства платформы. Новый файл — новый раздел.
   */
  private async read(tenantId?: string | null): Promise<{ file: string; title: string; body: string }[]> {
    const files = await this.readDisk();
    const over = this.botTexts ? await this.botTexts.effective('handbook', tenantId ?? null).catch(() => new Map<string, Record<string, unknown>>()) : new Map<string, Record<string, unknown>>();
    if (!over.size) return files.map((f) => ({ ...f, body: pickReferralText(f.body) }));
    const titled = (file: string, body: string) => {
      const head = body.split('\n').find((l) => l.startsWith('# '));
      return { file, title: (head ? head.slice(2) : file.replace(/\.md$/, '')).trim(), body };
    };
    const out = files.map((f) => (over.has(f.file) ? titled(f.file, String(over.get(f.file)?.markdown ?? f.body).trim()) : f));
    for (const [file, b] of over) if (!files.some((f) => f.file === file) && String(b.markdown ?? '').trim()) out.push(titled(file, String(b.markdown).trim()));
    // #5755: слова об акции — прежние или новые, смотря запущена ли она
    return out.map((f) => ({ ...f, body: pickReferralText(f.body) })).sort((a, b) => a.file.localeCompare(b.file));
  }

  /** Разделы справочника с диска: имя файла, заголовок, текст. */
  private async readDisk(): Promise<{ file: string; title: string; body: string }[]> {
    let names: string[] = [];
    try {
      names = (await readdir(this.dir)).filter((n) => n.endsWith('.md')).sort();
    } catch (e) {
      this.log.warn(`справочник не найден в ${this.dir}: ${(e as Error).message}`);
      return [];
    }
    const out: { file: string; title: string; body: string }[] = [];
    for (const file of names) {
      const raw = (await readFile(join(this.dir, file), 'utf8')).trim();
      const body = serverIsEn() ? usdPrices(raw) : raw;
      // Заголовок раздела — первая строка «# …»; без неё берём имя файла.
      const head = body.split('\n').find((l) => l.startsWith('# '));
      out.push({ file, title: (head ? head.slice(2) : file.replace(/\.md$/, '')).trim(), body });
    }
    return out;
  }

  /** Что из справочника уже лежит в базе знаний этой организации. */
  private async loaded(tenantId: string) {
    const rows = await this.db.many<{ id: string; title: string; body: string; updated_at: Date }>(
      `SELECT id::text, title, body, updated_at FROM regulations WHERE tenant_id=$1 AND title LIKE $2`,
      [tenantId, `${PREFIX}%`],
    );
    return new Map(rows.map((r) => [r.title, r]));
  }

  /**
   * Что сейчас знает помощник: разделы, дата загрузки и пометка «текст изменился».
   *
   * Пометка важнее, чем кажется: документация правится вместе с кодом, и без неё никто
   * не догадается, что справочник в базе знаний отстал от системы.
   */
  async state(tenantId: string) {
    const [files, byTitle] = await Promise.all([this.read(tenantId), this.loaded(tenantId)]);
    const sections = files.map((f) => {
      const row = byTitle.get(PREFIX + f.title);
      return {
        title: f.title,
        chars: f.body.length,
        loadedAt: row ? row.updated_at : null,
        /** Текст на диске отличается от загруженного — раздел пора обновить. */
        stale: !row || row.body.trim() !== f.body,
      };
    });
    const dates = sections.map((s) => s.loadedAt).filter(Boolean) as Date[];
    return {
      sections,
      loadedAt: dates.length ? new Date(Math.max(...dates.map((d) => new Date(d).getTime()))).toISOString() : null,
      stale: sections.some((s) => s.stale),
    };
  }

  /** Загрузить справочник в базу знаний: обновить изменившееся и переиндексировать. */
  async load(tenantId: string, userId: string) {
    const [files, byTitle] = await Promise.all([this.read(tenantId), this.loaded(tenantId)]);
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    for (const f of files) {
      const title = PREFIX + f.title;
      const row = byTitle.get(title);
      if (row && row.body.trim() === f.body) { unchanged += 1; continue; }
      if (row) {
        await this.db.query(
          `UPDATE regulations SET body=$3, updated_at=now(), is_system=TRUE WHERE tenant_id=$1 AND id=$2`,
          [tenantId, row.id, f.body],
        );
        this.knowledge.enqueue(tenantId, 'regulation', row.id);
        updated += 1;
      } else {
        const created = await this.db.one<{ id: string }>(
          `INSERT INTO regulations (tenant_id, title, body, created_by, is_system)
           VALUES ($1,$2,$3,$4,TRUE) RETURNING id`,
          [tenantId, title, f.body, userId],
        );
        if (created) this.knowledge.enqueue(tenantId, 'regulation', String(created.id));
        added += 1;
      }
    }
    const removed = await this.prune(tenantId, files.map((f) => PREFIX + f.title));
    if (added || updated || removed) {
      this.log.log(`справочник: ${added} новых, ${updated} обновлено, ${unchanged} без изменений, ${removed} убрано`);
    }
    return { added, updated, unchanged, removed, total: files.length, ...(await this.state(tenantId)) };
  }

  /**
   * Убрать разделы, которых в справочнике больше нет.
   *
   * Раздел узнаётся по названию, а название берётся из заголовка файла — значит, любая
   * его правка заводит НОВЫЙ документ, а прежний остаётся сиротой. Ровно это и
   * случилось при переименовании продукта: «Начало работы в TeamCRM» стало «Начало
   * работы в QEVO», и в каждой организации осталось по лишнему документу, который
   * помощник по-прежнему находил и цитировал.
   *
   * Поэтому уборка — часть загрузки, а не разовая миграция: переименуют заголовок ещё
   * раз, и всё сойдётся само.
   */
  private async prune(tenantId: string, keep: string[]): Promise<number> {
    if (!keep.length) return 0; // файлов не нашли — не время сносить загруженное
    const stale = await this.db.many<{ id: string }>(
      `SELECT id::text FROM regulations
        WHERE tenant_id=$1 AND title LIKE $2 AND NOT (title = ANY($3::text[]))`,
      [tenantId, `${PREFIX}%`, keep],
    );
    for (const r of stale) {
      await this.kRepo.deleteBySource(tenantId, 'regulation', r.id);
      await this.db.query(`DELETE FROM regulations WHERE tenant_id=$1 AND id=$2`, [tenantId, r.id]);
    }
    return stale.length;
  }

  /**
   * Разделы, потерявшие поисковый индекс, — обратно в очередь.
   *
   * Текст документа и его куски в поиске живут отдельно: документ можно переименовать
   * (как при смене названия продукта) или потерять индекс, и тогда справочник есть, а
   * найти его нельзя — помощник снова отвечает «не нашёл». Сверяем наличие кусков и
   * ставим потерянные на индексацию: это дешевле, чем разбираться потом по жалобе.
   */
  private async reindexLost(): Promise<void> {
    const rows = await this.db.many<{ id: string; tenant_id: string }>(
      `SELECT r.id::text, r.tenant_id::text
         FROM regulations r
        WHERE r.title LIKE $1
          -- Только что записанное не трогаем: его уже поставила в очередь загрузка,
          -- а два воркера на один источник дерутся за уникальный ключ кусков.
          AND r.updated_at < now() - interval '1 minute'
          AND NOT EXISTS (
            SELECT 1 FROM knowledge_chunks k
             WHERE k.tenant_id = r.tenant_id AND k.source_type = 'regulation' AND k.source_id = r.id
          )`,
      [`${PREFIX}%`],
    );
    for (const r of rows) this.knowledge.enqueue(r.tenant_id, 'regulation', r.id);
    if (rows.length) this.log.log(`справочник: заново индексируем разделов ${rows.length}`);
  }

  /**
   * Держим справочник равным выложенному — по всем организациям.
   *
   * Иначе документация живёт в репозитории, а помощник отвечает по прошлогодней:
   * помнить о кнопке после каждого релиза никто не будет.
   */
  private newBusy = false;
  /** Пространства за последнюю неделю без справочника — загрузить (одно за другим). */
  async syncNew(): Promise<void> {
    if (this.newBusy) return;
    this.newBusy = true;
    try {
      const rows = await this.db.many<{ id: string }>(
        `SELECT t.id::text FROM tenants t
          WHERE t.created_at > now() - interval '7 days'
            AND NOT EXISTS (SELECT 1 FROM regulations r WHERE r.tenant_id = t.id AND r.title LIKE $1)
          ORDER BY t.id LIMIT 5`,
        [`${PREFIX}%`],
      );
      for (const r of rows) await this.ensure(r.id);
    } catch (e) {
      this.log.warn(`справочник новым пространствам: ${(e as Error).message}`);
    } finally { this.newBusy = false; }
  }

  async syncAll(): Promise<void> {
    try {
      const tenants = await this.db.many<{ id: string }>(`SELECT id::text FROM tenants`);
      for (const t of tenants) {
        const titles = (await this.read(t.id)).map((f) => PREFIX + f.title);
        // Сироты убираются и там, где тексты не менялись: переименованный раздел
        // оставляет прежний документ на месте, а «нестарым» он выглядит как раз потому,
        // что новый уже загружен.
        await this.prune(t.id, titles);
        const st = await this.state(t.id);
        if (!st.stale) continue;
        // Автор регламента — владелец организации: у справочника должен быть хозяин.
        const owner = await this.db.one<{ id: string }>(
          `SELECT u.id::text FROM users u JOIN roles r ON r.id = u.role_id
            WHERE u.tenant_id=$1 AND r.code='owner' AND u.is_active ORDER BY u.id LIMIT 1`,
          [t.id],
        );
        if (!owner) continue;
        await this.load(t.id, owner.id);
      }
      await this.reindexLost();
    } catch (e) {
      this.log.warn(`справочник не синхронизирован: ${(e as Error).message}`);
    }
  }
}
