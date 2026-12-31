import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { TeamModule } from '../team/team.module';
import { AuthModule } from '../auth/auth.module';
import { VelocityModule } from '../velocity/velocity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AccountDeletionService } from './account-deletion.service';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';

@Module({
  imports: [UsersModule, TeamModule, AuthModule, VelocityModule, NotificationsModule],
  controllers: [AccountController],
  providers: [AccountService, AccountDeletionService],
  // #5118: QEVO-бот отвечает «мой тариф», «реферальная ссылка», «тихие часы» теми же методами, что и кабинет
  exports: [AccountService],
})
export class AccountModule {}
