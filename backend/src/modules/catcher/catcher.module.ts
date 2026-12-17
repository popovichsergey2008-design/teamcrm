import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { ChatsModule } from '../chats/chats.module';
import { NlModule } from '../nl/nl.module';
import { PromptsModule } from '../prompts/prompts.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { StickersModule } from '../stickers/stickers.module';
import { CatcherController } from './catcher.controller';
import { CatcherService } from './catcher.service';

/**
 * #5228 «Основа ИИ-функций и Ловец договорённостей», этап 1. Отдельным модулем поверх чатов:
 * чатам не нужно знать о Ловце — связь через хуки (chat-hooks).
 */
@Module({
  imports: [ChatsModule, NlModule, RealtimeModule, AiModule, StickersModule, PromptsModule],
  controllers: [CatcherController],
  providers: [CatcherService],
  exports: [CatcherService],
})
export class CatcherModule {}
