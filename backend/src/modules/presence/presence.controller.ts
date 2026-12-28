import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { ManualStatus, PresenceService } from './presence.service';

export class PresenceStatusDto {
  @IsOptional() @IsIn(['busy', 'away', null]) status!: ManualStatus;
}

export class BrowserDto { @IsUUID() id!: string }

@ApiTags('presence')
@ApiBearerAuth()
@Controller('presence')
@Roles('owner', 'manager', 'member')
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  /** Кто в сети, кого когда видели, кто что о себе поставил — для Chat Bar. */
  @Get()
  snapshot(@CurrentUser() u: AuthUser) {
    return this.presence.snapshot(u.tenantId);
  }

  /** #5687: случайный номер браузера — чтобы владелец платформы увидел повторный пробный. */
  @Post('browser') @HttpCode(200)
  browser(@CurrentUser() u: AuthUser, @Body() dto: BrowserDto) {
    return this.presence.rememberBrowser(u.tenantId, u.userId, dto.id);
  }

  /** Свой статус: «занят», «отошёл» или ничего. Только руками. */
  @Put('status')
  setStatus(@CurrentUser() u: AuthUser, @Body() dto: PresenceStatusDto) {
    return this.presence.setStatus(u.tenantId, u.userId, dto.status ?? null);
  }
}
