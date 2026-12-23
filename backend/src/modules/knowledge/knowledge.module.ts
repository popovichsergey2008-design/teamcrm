import { PlatformKbService } from './platform-kb.service';
import { Module } from '@nestjs/common';
import { HelpImageController } from './help-image.controller';
import { AiModule } from '../ai/ai.module';
import { FilesModule } from '../files/files.module';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeRepository } from './knowledge.repository';
import { RegulationsService } from './regulations.service';
import { HandbookService } from './handbook.service';
import { MemoryIndexer } from './memory-indexer.service';
import { FileOcrService } from './file-ocr.service';
import { FileTextController } from './file-text.controller';

@Module({
  imports: [AiModule, FilesModule],
  controllers: [KnowledgeController, HelpImageController, FileTextController],
  providers: [KnowledgeService, KnowledgeRepository, RegulationsService, HandbookService, MemoryIndexer, PlatformKbService, FileOcrService],
  exports: [KnowledgeService, HandbookService, MemoryIndexer, PlatformKbService],
})
export class KnowledgeModule {}
