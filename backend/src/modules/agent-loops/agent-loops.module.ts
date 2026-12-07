import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AnthillModule } from '../anthill/anthill.module';
import { ChatsModule } from '../chats/chats.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { ProactiveModule } from '../proactive/proactive.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { AgentLoopsController } from './agent-loops.controller';
import { AgentLoopsRepository } from './agent-loops.repository';
import { AgentLoopsService } from './agent-loops.service';

/**
 * #5176: фоновый помощник QEVO-бота — детектор незакрытых дел (промпт agent.loops),
 * доставка в личку с ботом / задачу / чат, частота, тишина, журнал для консоли обучения.
 * События приходят через реестры хуков (chat-hooks, task-hooks, meeting-hooks), не зависимостями.
 */
@Module({
  imports: [AiModule, AnthillModule, ChatsModule, KnowledgeModule, ProactiveModule, RealtimeModule],
  controllers: [AgentLoopsController],
  providers: [AgentLoopsRepository, AgentLoopsService],
  exports: [AgentLoopsService, AgentLoopsRepository],
})
export class AgentLoopsModule {}
