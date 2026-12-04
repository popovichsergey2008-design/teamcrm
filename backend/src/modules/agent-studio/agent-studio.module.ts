import { Module } from '@nestjs/common';
import { AnthillModule } from '../anthill/anthill.module';
import { PconsoleModule } from '../pconsole/pconsole.module';
import { AgentStudioController } from './agent-studio.controller';
import { AgentStudioGuard } from './agent-studio.guard';
import { AgentStudioRepository } from './agent-studio.repository';
import { AgentStudioService } from './agent-studio.service';

/** #5127: «Обучение агента» — панель в консоли владельца и API для Claude Code. */
@Module({
  imports: [PconsoleModule, AnthillModule],
  controllers: [AgentStudioController],
  providers: [AgentStudioRepository, AgentStudioService, AgentStudioGuard],
})
export class AgentStudioModule {}
