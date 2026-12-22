import { Module } from '@nestjs/common';
import { SalesLeadsModule } from '../sales-leads/sales-leads.module';
import { TelegramModule } from '../telegram/telegram.module';
import { TgChainRepository } from './tg-chain.repository';
import { TgChainService } from './tg-chain.service';

/** #5461: цепочка сообщений Telegram-бота от Евгении новым пользователям. */
@Module({ imports: [TelegramModule, SalesLeadsModule], providers: [TgChainService, TgChainRepository], exports: [TgChainService] })
export class TgChainModule {}
