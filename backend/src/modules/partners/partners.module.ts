import { IndexNowController, IndexNowService } from './indexnow.service';
import { OfflineConversionsService } from './offline-conversions.service';
import { Global, Module } from '@nestjs/common';
import { PartnersService } from './partners.service';

/** #5039: партнёрские коды — нужны регистрации, оплате и консоли владельца. */
@Global()
@Module({ controllers: [IndexNowController], providers: [PartnersService, OfflineConversionsService, IndexNowService], exports: [PartnersService, OfflineConversionsService] })
export class PartnersModule {}
