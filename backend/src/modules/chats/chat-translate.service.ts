import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { maskSecrets } from '../../common/secrets';
import { DbService } from '../../database/db.service';
import { AiService } from '../ai/ai.service';
import { PromptsService } from '../prompts/prompts.service';
import { ChatsService } from './chats.service';
import { isLang, langOf, parseTranslations, TRANSLATE_PROMPT_KEY, TRANSLATE_SYSTEM } from './chat-translate';

const MAX_IDS = 40;
const MAX_CHARS = 3000;

/**
 * #5166: сообщения коллег на языке читателя.
 *
 * Клиент просит перевод для видимых сообщений, чей язык письма не совпадает с языком
 * человека. Перевод делает нейросеть компании одним запросом на пачку и запоминается
 * на сообщение и язык. Секреты маскируются до модели — в переводе они остаются точками.
 * Промпт — в PromptOps (ключ chat.translate): владелец правит его в «Настройки бота → Промпты».
 */
@Injectable()
export class ChatTranslateService implements OnModuleInit {
  private readonly log = new Logger('ChatTranslate');

  constructor(
    private readonly db: DbService,
    private readonly ai: AiService,
    private readonly prompts: PromptsService,
    private readonly chats: ChatsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.prompts.ensureGlobal({
      key: TRANSLATE_PROMPT_KEY, title: 'Перевод сообщений чата',
      description: 'Сообщения коллег на другом языке показываются читателю переводом (#5166). Модели приходит JSON: target (язык читателя) и items[{id,text}]. Ответ строго JSON {"items":[{"id","text"}]}.',
      body: TRANSLATE_SYSTEM,
    });
  }

  async translate(tenantId: string, chatId: string, user: { userId: string; role: string }, ids: string[], lang: string) {
    if (!isLang(lang)) throw AppException.validation('Неизвестный язык');
    await this.chats.assertAccess(tenantId, chatId, user);
    const uniq = [...new Set(ids.map(String))].slice(0, MAX_IDS);
    const rows = await this.db.many<{ id: string; body: string | null; transcript: string | null }>(
      `SELECT id::text, body, transcript FROM chat_messages
        WHERE tenant_id = $1 AND chat_id = $2 AND id = ANY($3::bigint[]) AND deleted_at IS NULL`,
      [tenantId, chatId, uniq],
    );
    const want = rows
      .map((r) => ({ id: r.id, text: String(r.body ?? r.transcript ?? '').slice(0, MAX_CHARS), src: langOf(r.body ?? r.transcript) }))
      .filter((r) => r.text && r.src && r.src !== lang) as { id: string; text: string; src: string }[];
    const translations: Record<string, { text: string; from: string }> = {};
    if (!want.length) return { translations };

    const cached = await this.db.many<{ message_id: string; src: string; text: string }>(
      `SELECT message_id::text, src, text FROM chat_message_translations WHERE message_id = ANY($1::bigint[]) AND lang = $2`,
      [want.map((w) => w.id), lang],
    );
    for (const c of cached) translations[c.message_id] = { text: c.text, from: c.src };
    const missing = want.filter((w) => !translations[w.id]);
    if (!missing.length) return { translations };
    if (!(await this.ai.hasModel(tenantId))) {
      throw AppException.conflict('Для перевода нужна нейросеть: ключ задаётся в Настройки → Интеграции → ИИ');
    }

    const prompt = await this.prompts.resolve(tenantId, TRANSLATE_PROMPT_KEY, {}, user.userId);
    const payload = JSON.stringify({ target: lang, items: missing.map((m) => ({ id: m.id, text: maskSecrets(m.text) })) });
    let raw = '';
    try {
      raw = await this.ai.generate(tenantId, prompt?.body ?? TRANSLATE_SYSTEM, payload, 'chat_translate', {
        promptVersionId: prompt?.versionId ?? null, fast: true, timeoutMs: 25_000,
        maxTokens: Math.min(6000, 400 + missing.reduce((s, m) => s + Math.ceil(m.text.length / 2), 0)),
      });
    } catch (e) {
      this.log.warn(`перевод: ${(e as Error).message}`);
      throw AppException.conflict('Перевод сейчас недоступен — попробуйте позже');
    }
    const got = parseTranslations(raw, missing.map((m) => m.id));
    for (const m of missing) {
      const text = got.get(m.id);
      if (!text) continue;
      translations[m.id] = { text, from: m.src };
      await this.db.query(
        `INSERT INTO chat_message_translations (message_id, lang, src, text) VALUES ($1, $2, $3, $4)
         ON CONFLICT (message_id, lang) DO UPDATE SET text = EXCLUDED.text, src = EXCLUDED.src`,
        [m.id, lang, m.src, text],
      ).catch((e: Error) => this.log.warn(`кэш перевода: ${e.message}`));
    }
    return { translations };
  }
}
