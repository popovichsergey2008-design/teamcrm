import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { maskSecrets } from '../../common/secrets';
import { AiService } from '../ai/ai.service';
import { DbService } from '../../database/db.service';
import { extractAudioChunks } from '../meetings/audio.util';

/** Меньше — запись без звука: кнопку нажали и сразу отпустили. */
const EMPTY_CLIP_BYTES = 2_000;
/** Больше распознавание файлом не принимает (предел OpenAI — 25 МБ). */
const STT_FILE_LIMIT = 24 * 1024 * 1024;

/**
 * Помощник внутри переписки.
 *
 * Три разные задачи, но одно правило, которое важнее всех трёх: **ИИ видит только то,
 * что видит спрашивающий**. Ответ по чужой переписке — не удобство, а утечка, поэтому
 * каждая выборка здесь ограничена чатами человека тем же условием, что и список чатов:
 * он участник — или это чат проекта, доступный всей команде.
 *
 * 1. `@AI` в чате — вопрос по истории этого разговора.
 * 2. Сводка непрочитанного: «47 непрочитанных» — это не ответ на вопрос «что там».
 * 3. Поиск по переписке словами: «где Глеб писал пароль от стенда».
 */
@Injectable()
export class ChatsAiService {
  private readonly log = new Logger('ChatsAi');

  constructor(private readonly db: DbService, private readonly ai: AiService) {}

  /** Чаты, доступные человеку. Одно условие на все три сценария — чтобы не разошлись. */
  private static readonly SCOPE = `(
    c.kind = 'project'
    OR EXISTS (SELECT 1 FROM chat_members m WHERE m.chat_id = c.id AND m.user_id = $2)
  )`;

  /**
   * Вопрос помощнику по этому чату.
   *
   * Берём последние сообщения, а не всю историю: дальше растёт цена, а не качество.
   * Ответ возвращаем — сохранением занимается ChatsService, чтобы вся запись в чат
   * шла одним путём.
   */
  async answer(tenantId: string, chatId: string, userId: string, question: string, crm?: Record<string, unknown>): Promise<string> {
    const text = String(question ?? '').trim();
    if (text.length < 2) throw AppException.validation('Слишком короткий вопрос');

    const rows = await this.db.many<{ author_name: string | null; body: string; created_at: Date; is_ai: boolean }>(
      `SELECT u.full_name AS author_name, m.body, m.created_at, m.is_ai
         FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
    LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id=$1 AND m.chat_id=$3 AND m.deleted_at IS NULL AND ${ChatsAiService.SCOPE}
        ORDER BY m.id DESC LIMIT 60`,
      [tenantId, userId, chatId],
    );
    if (!rows.length) throw AppException.validation('В этом чате пока не о чем спрашивать');

    const history = rows.reverse().map((r) => ({
      author: r.is_ai ? 'AI-помощник' : (r.author_name ?? 'система'),
      at: new Date(r.created_at).toLocaleString('ru-RU'),
      text: maskSecrets(String(r.body ?? '')).slice(0, 800),
    }));

    // Контекст CRM — проект, задачи, последний мит — приходит от ChatsService уже
    // проверенным: помощник видит ровно то, что видит спрашивающий, и не больше.
    return this.generate(tenantId, ASK_SYSTEM, { question: text, history, crm: crm ?? null }, 'chat_assistant');
  }

  /**
   * Сводка непрочитанного.
   *
   * «47 непрочитанных» не отвечает на единственный вопрос, который человек задаёт,
   * открывая чат после отпуска: что там решили и что от меня хотят. Без chatId
   * собираем по всем чатам — это и есть «что я пропустил».
   */
  async digest(tenantId: string, userId: string, chatId?: string | null): Promise<{ text: string; messages: number }> {
    const rows = await this.db.many<{ chat: string; author_name: string | null; body: string; created_at: Date }>(
      `SELECT COALESCE(p.name, c.title, peer.full_name, 'Личный диалог') AS chat,
              u.full_name AS author_name, m.body, m.created_at
         FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
    LEFT JOIN projects p ON p.id = c.project_id
    LEFT JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $2
    LEFT JOIN LATERAL (
           SELECT u2.full_name FROM chat_members m2
             JOIN users u2 ON u2.id = m2.user_id
            WHERE m2.chat_id = c.id AND m2.user_id <> $2 AND c.kind = 'dm' LIMIT 1
         ) peer ON TRUE
    LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id=$1 AND m.deleted_at IS NULL AND ${ChatsAiService.SCOPE}
          AND m.author_id IS DISTINCT FROM $2::bigint
          AND (me.last_read_at IS NULL OR m.created_at > me.last_read_at)
          AND ($3::bigint IS NULL OR c.id = $3::bigint)
        ORDER BY m.created_at DESC LIMIT 200`,
      [tenantId, userId, chatId ?? null],
    );
    if (!rows.length) return { text: 'Непрочитанного нет — всё разобрано.', messages: 0 };

    const history = rows.reverse().map((r) => ({
      chat: r.chat,
      author: r.author_name ?? 'система',
      at: new Date(r.created_at).toLocaleString('ru-RU'),
      text: maskSecrets(String(r.body ?? '')).slice(0, 600),
    }));
    const text = await this.generate(tenantId, DIGEST_SYSTEM, { history }, 'chat_digest');
    return { text, messages: rows.length };
  }

  /**
   * Поиск по переписке словами.
   *
   * Сначала находим кандидатов обычным поиском по тексту, и только потом отдаём их
   * модели: спрашивать её «поищи в базе» бессмысленно — она базы не видит, а список
   * ссылок нужен настоящий, а не пересказанный по памяти.
   */
  async search(tenantId: string, userId: string, query: string) {
    const q = String(query ?? '').trim();
    if (q.length < 3) throw AppException.validation('Слишком короткий запрос');

    // ключевые слова: длинные слова запроса — предлоги и «где» только мешают
    const words = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3).slice(0, 6);
    const pattern = words.length ? words.map((w) => `%${w}%`) : [`%${q}%`];

    const hits = await this.db.many<{
      id: string; chat_id: string; chat: string; author_name: string | null; body: string; created_at: Date;
    }>(
      `SELECT m.id, m.chat_id,
              COALESCE(p.name, c.title, peer.full_name, 'Личный диалог') AS chat,
              u.full_name AS author_name, m.body, m.created_at
         FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
    LEFT JOIN projects p ON p.id = c.project_id
    LEFT JOIN LATERAL (
           SELECT u2.full_name FROM chat_members m2
             JOIN users u2 ON u2.id = m2.user_id
            WHERE m2.chat_id = c.id AND m2.user_id <> $2 AND c.kind = 'dm' LIMIT 1
         ) peer ON TRUE
    LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id=$1 AND m.deleted_at IS NULL AND ${ChatsAiService.SCOPE}
          AND m.body ILIKE ANY($3::text[])
        ORDER BY m.created_at DESC LIMIT 40`,
      [tenantId, userId, pattern],
    );
    if (!hits.length) return { answer: 'В доступной переписке ничего похожего не нашлось.', refs: [] };

    const answer = await this.generate(tenantId, SEARCH_SYSTEM, {
      question: q,
      found: hits.map((h, i) => ({
        n: i + 1, chat: h.chat, author: h.author_name ?? 'система',
        at: new Date(h.created_at).toLocaleString('ru-RU'), text: maskSecrets(String(h.body ?? '')).slice(0, 600),
      })),
    }, 'chat_search');

    return {
      answer,
      refs: hits.slice(0, 10).map((h) => ({
        messageId: String(h.id), chatId: String(h.chat_id), chat: h.chat,
        author: h.author_name, at: h.created_at, text: maskSecrets(String(h.body ?? '')).slice(0, 200),
      })),
    };
  }

  /** Есть ли у компании распознавание речи: нет — клип не обещает расшифровку (#4643). */
  canTranscribe(tenantId: string): Promise<boolean> {
    return this.ai.canTranscribe(tenantId).catch(() => false);
  }

  /**
   * Расшифровка клипа.
   *
   * Видео с экрана тоже сюда: распознаётся звуковая дорожка, а извлекает её тот же
   * конвейер, что и у записей созвонов. Ошибку наверх не поднимаем — вызывающий
   * отправит клип без текста, и это лучше, чем потерять запись.
   */
  async transcribe(tenantId: string, buffer: Buffer, fileName: string): Promise<string> {
    try {
      const { chunks } = await extractAudioChunks(buffer, fileName);
      const parts: string[] = [];
      for (const chunk of chunks) {
        const text = await this.ai.transcribeAudio(tenantId, chunk.buffer, chunk.name);
        if (text?.trim()) parts.push(text.trim());
      }
      return parts.join(' ').slice(0, 4000);
    } catch (e) {
      this.log.warn(`расшифровка клипа: ${(e as Error).message}`);
      return '';
    }
  }

  /**
   * #4902, п. 14: расшифровка клипа с метками времени (сегменты Whisper verbose_json) —
   * для «0:42 баг» у записи экрана и кратко у голосового. Куски по 10 минут идут
   * параллельно: запись до 5 минут — один кусок, и текст готов за один запрос.
   * Сегментов нет (заглушка, сбой) — обычная расшифровка, без меток.
   */
  async transcribeTimed(tenantId: string, buffer: Buffer, fileName: string): Promise<{ text: string; segments: { start: number; end: number; text: string }[]; durationSec: number; error?: string }> {
    /*
      #5207: причина отказа, которую можно сказать человеку (например, «закончился баланс
      сервиса распознавания»). Раньше она терялась здесь, и экран просто возвращал «В текст».
    */
    let error: string | undefined;
    const note = (e: unknown) => { if (e instanceof AppException && !error) error = e.message; };
    try {
      const { chunks, durationSec } = await extractAudioChunks(buffer, fileName);
      const parts = await Promise.all(chunks.map(async (chunk) => {
        const segs = await this.ai.transcribeSegments(tenantId, chunk.buffer, chunk.name, Math.min(600, Math.max(0, durationSec - chunk.offsetSec))).catch((e) => { note(e); return []; });
        if (segs.length) return { segs: segs.map((s) => ({ start: s.start + chunk.offsetSec, end: s.end + chunk.offsetSec, text: s.text })), text: '' };
        // без сегментов — хотя бы текст
        const text = await this.ai.transcribeAudio(tenantId, chunk.buffer, chunk.name).catch((e) => { note(e); return ''; });
        return { segs: [], text: String(text ?? '').trim() };
      }));
      /*
        31.12.2026: из сжатого mp3 Whisper на живой речи выдал «Продолжение следует…», фильтр
        выдумок её убрал — и человек видел «не расшифровано» при каждом нажатии. Исходный
        файл той же моделью распознаётся; не вышло и так — второй моделью.
      */
      if (parts.length === 1 && !error && !parts[0].segs.length && !parts[0].text
        && buffer.length > EMPTY_CLIP_BYTES && buffer.length <= STT_FILE_LIMIT) {
        const segs = await this.ai.transcribeSegments(tenantId, buffer, fileName, Math.min(600, Math.max(0, durationSec))).catch((e) => { note(e); return []; });
        const said = segs.length || error ? '' : await this.ai.transcribeAudio(tenantId, buffer, fileName, undefined, { fast: true }).catch((e) => { note(e); return ''; });
        parts[0] = { segs, text: String(said ?? '').trim() };
      }
      const segments = parts.flatMap((p) => p.segs);
      const text = parts.map((p) => (p.segs.length ? p.segs.map((s) => s.text).join(' ') : p.text)).filter(Boolean).join(' ').trim();
      return { text: text.slice(0, 8000), segments, durationSec, ...(text ? {} : { error }) };
    } catch (e) {
      this.log.warn(`расшифровка клипа с метками: ${(e as Error).message}`);
      note(e);
      return { text: '', segments: [], durationSec: 0, error };
    }
  }

  /**
   * Причесать расшифровку голосового (просьба заказчика).
   *
   * Whisper отдаёт поток слов без знаков препинания и заглавных букв: «так константин
   * еще поставь это самое на оплату как ты вот делал…». Читать такое невозможно, и
   * голосовые перестают слушать и писать.
   *
   * Модель здесь НЕ пересказывает и НЕ сокращает: только расставляет знаки, делит на
   * предложения, чинит очевидные ослышки и убирает слова-паразиты. Пересказ был бы
   * хуже исходника — в рабочей переписке важны именно сказанные слова, а решение о
   * формулировке остаётся за автором: сообщение он может поправить как любое своё.
   *
   * Не получилось — возвращаем расшифровку как есть: текст без знаков лучше, чем его
   * отсутствие, и запись из-за недоступности модели терять нельзя.
   */
  async tidyTranscript(tenantId: string, text: string): Promise<string> {
    const raw = String(text ?? '').trim();
    if (raw.length < 12) return raw;
    try {
      const out = await this.ai.generate(tenantId, TIDY_SYSTEM, JSON.stringify({ text: raw.slice(0, 6000) }), 'chat_voice_tidy', { promptKey: 'chat.voice_tidy', promptTitle: 'Голосовое в чате — привести текст в порядок',
        // расставить знаки «думающая» модель не нужна: она отвечала до 20 с, быстрая — 1–5 с теми же словами
        fast: true, maxTokens: 3000 });
      const clean = String(out ?? '').trim().replace(/^«|»$/g, '');
      if (!clean) return raw;
      /*
        Страховка от пересказа: если модель вернула вдвое короче сказанного, она не
        причесала, а пересказала — берём исходную расшифровку. Потерять половину
        поручения хуже, чем прочитать его без запятых.
      */
      if (clean.length < raw.length * 0.5) return raw;
      return clean.slice(0, 4000);
    } catch (e) {
      this.log.warn(`причёсывание расшифровки: ${(e as Error).message}`);
      return raw;
    }
  }

  /** Один вызов модели на все сценарии: разные промпты, одинаковая обработка отказа. */
  private async generate(tenantId: string, system: string, payload: unknown, feature: string): Promise<string> {
    try {
      // #5309: ключи PromptOps по сценарию
      const key = system === ASK_SYSTEM ? { promptKey: 'chat.assistant', promptTitle: '@AI в чате' }
        : system === DIGEST_SYSTEM ? { promptKey: 'chat.digest', promptTitle: 'Сводка непрочитанного в чате' }
          : system === SEARCH_SYSTEM ? { promptKey: 'chat.search', promptTitle: 'Поиск по переписке словами' } : undefined;
      const raw = await this.ai.generate(tenantId, system, JSON.stringify(payload), feature, key);
      const text = String(raw ?? '').trim();
      if (!text) throw new Error('пустой ответ');
      return text.slice(0, 4000);
    } catch (e) {
      this.log.warn(`${feature}: ${(e as Error).message}`);
      throw AppException.conflict('ИИ сейчас недоступен — попробуйте ещё раз');
    }
  }
}

/**
 * Задания моделям.
 *
 * Общее у всех трёх: отвечать по присланному, а не по общим соображениям. Модель,
 * дописывающая недостающее, в рабочей переписке хуже, чем молчащая: придуманную
 * договорённость примут за настоящую.
 */
const ASK_SYSTEM = [
  'Ты — помощник в рабочем чате. Отвечай на вопрос ПО ПРИСЛАННОЙ переписке этого чата.',
  'Чего в переписке нет — того не выдумывай; так и скажи, что этого в разговоре не было.',
  'Не пересказывай переписку целиком: человек её видит. Отвечай на заданный вопрос.',
  'Пиши по-русски, коротко и по делу: 2–6 предложений или короткий список.',
  'Если в переписке есть договорённость или решение — назови, кто и когда это сказал.',
  'В поле crm — то, к чему привязан чат: проект с живыми задачами, связанные задачи, итог последнего созвона.',
  'На вопросы о задачах, сроках, статусах и решениях отвечай по crm так же, как по переписке; номера задач называй как #N.',
].join(' ');

const DIGEST_SYSTEM = [
  'Ты — помощник, который пересказывает пропущенную переписку.',
  'Сгруппируй по чатам. По каждому: что решили, что изменилось, что требуется от читателя.',
  'Главное — ВОПРОСЫ И ПРОСЬБЫ, адресованные читателю: их выноси первыми и явно.',
  'Не пересказывай каждое сообщение — только то, ради чего человек стал бы это читать.',
  'Пиши по-русски. Не больше 12 строк. Без вводных фраз вроде «в этой переписке обсуждалось».',
].join(' ');

const TIDY_SYSTEM = [
  'Ты приводишь в порядок расшифровку голосового сообщения.',
  'Верни ТОТ ЖЕ текст: расставь знаки препинания и заглавные буквы, раздели на предложения и абзацы.',
  'Исправь очевидные ослышки распознавания (имена, названия, числа) — только если исправление очевидно из контекста.',
  'Убери слова-паразиты и повторы («это самое», «ну», «вот»), если без них смысл не меняется.',
  'НИЧЕГО не сокращай, не пересказывай и не добавляй от себя. Не отвечай на сообщение.',
  'Сохрани язык оригинала. В ответе — только готовый текст, без пояснений и кавычек.',
].join(' ');

const SEARCH_SYSTEM = [
  'Ты — поиск по рабочей переписке. Тебе прислали найденные сообщения с номерами.',
  'Ответь на вопрос человека, опираясь ТОЛЬКО на них, и укажи, кто и когда это писал.',
  'Если среди присланного ответа нет — скажи прямо, что не нашлось; не додумывай.',
  'Пиши по-русски, коротко: сначала ответ, потом 1–3 подтверждающие цитаты.',
].join(' ');
