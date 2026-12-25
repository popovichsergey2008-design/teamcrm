import { Global, Module } from '@nestjs/common';
import { AiGateway } from './ai-gateway';
import { AiGuardService } from './ai-guard.service';
import { AiService } from './ai.service';
import { AiSpendService } from './ai-spend.service';
import { AiSettingsService } from './ai-settings.service';
import { AiUsageController } from './ai-usage.controller';
import { IntegrationCryptoService } from '../integrations/crypto.service';
import { AiStatsController } from './ai-stats.controller';

/** Global: AiService — единственная точка вызовов к LLM/Whisper. BYOK-ключи per-tenant. */
@Global()
@Module({
  controllers: [AiUsageController, AiStatsController],
  providers: [AiService, AiSettingsService, IntegrationCryptoService, AiGateway, AiGuardService, AiSpendService],
  exports: [AiService, AiSettingsService, AiGateway, AiGuardService, AiSpendService],
})
export class AiModule {}
