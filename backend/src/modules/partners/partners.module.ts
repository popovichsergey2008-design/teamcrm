import { Global, Module } from '@nestjs/common';
import { PartnersService } from './partners.service';

/** #5039: партнёрские коды — нужны регистрации, оплате и консоли владельца. */
@Global()
@Module({ providers: [PartnersService], exports: [PartnersService] })
export class PartnersModule {}
