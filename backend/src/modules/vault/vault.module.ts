import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TasksModule } from '../tasks/tasks.module';
import { UsersModule } from '../users/users.module';
import { VaultController } from './vault.controller';
import { VaultCrypto } from './vault-crypto';
import { VaultLeaveService } from './vault-leave.service';
import { VaultService } from './vault.service';

/** #5682: раздел «Доступы», волна 1. Открыт только пространствам из VAULT_TENANTS — до внешней проверки безопасности. */
@Module({
  imports: [AuthModule, UsersModule, TasksModule, NotificationsModule],
  controllers: [VaultController],
  providers: [VaultService, VaultLeaveService, VaultCrypto],
})
export class VaultModule {}
