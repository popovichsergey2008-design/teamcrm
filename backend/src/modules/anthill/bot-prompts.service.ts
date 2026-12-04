import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PromptsService } from '../prompts/prompts.service';
import { BOT_PROMPT_KEYS, BOT_PROMPTS, BotPromptKey } from './bot-prompts';

export interface BotPrompt {
  text: string;
  /** Версия из PromptOps — для метрик расхода по версиям и следа ответа; null — взят текст из кода. */
  versionId: string | null;
  version: number | null;
}

/**
 * #5127: промпты QEVO-бота — через PromptOps, а не константами в коде.
 *
 * Текст в коде остаётся системным дефолтом: при старте он заводится (или обновляется)
 * как глобальная версия. Владелец правит промпт в «Настройки бота → Промпты» — это
 * клон для его пространства со своей историей версий; правка в коде такой клон не трогает,
 * вернуться к исходному можно кнопкой. Если PromptOps недоступен — работает текст из кода.
 */
@Injectable()
export class BotPromptsService implements OnModuleInit {
  private readonly log = new Logger('BotPrompts');

  constructor(private readonly prompts: PromptsService) {}

  async onModuleInit(): Promise<void> {
    for (const key of BOT_PROMPT_KEYS) {
      const d = BOT_PROMPTS[key];
      await this.prompts.ensureGlobal({ key, title: d.title, description: d.description, body: d.body });
    }
    this.log.log(`промпты бота в PromptOps: ${BOT_PROMPT_KEYS.length}`);
  }

  /** overrides — #5127: песочница консоли обучения подставляет текст только в один вопрос; версии у такого текста нет. */
  async get(tenantId: string, key: BotPromptKey, userId?: string, overrides?: Record<string, string> | null): Promise<BotPrompt> {
    const o = overrides?.[key];
    if (o && o.trim()) return { text: o, versionId: null, version: null };
    const r = await this.prompts.resolve(tenantId, key, {}, userId);
    if (!r || !r.body.trim()) return { text: BOT_PROMPTS[key].body, versionId: null, version: null };
    return { text: r.body, versionId: r.versionId, version: r.version };
  }
}
