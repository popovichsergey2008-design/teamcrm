import { Module } from '@nestjs/common';
import { AgentLoopsModule } from '../agent-loops/agent-loops.module';
import { AnthillModule } from '../anthill/anthill.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { MeetingsModule } from '../meetings/meetings.module';
import { AiModule } from '../ai/ai.module';
import { PconsoleModule } from '../pconsole/pconsole.module';
import { AgentStudioController } from './agent-studio.controller';
import { AgentStudioGuard } from './agent-studio.guard';
import { AgentStudioRepository } from './agent-studio.repository';
import { AgentStudioService } from './agent-studio.service';

/** #5127: «Обучение агента» — панель в консоли владельца и API для Claude Code. */
@Module({
  imports: [PconsoleModule, AnthillModule, AgentLoopsModule, KnowledgeModule, MeetingsModule, AiModule],
  controllers: [AgentStudioController],
  providers: [AgentStudioRepository, AgentStudioService, AgentStudioGuard],
})
export class AgentStudioModule {}
