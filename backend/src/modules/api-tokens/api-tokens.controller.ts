import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { ApiTokensService } from './api-tokens.service';

class CreateTokenDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
}

/** #5127: ключи доступа по API — выдаёт и отзывает владелец пространства. */
@ApiTags('auth')
@ApiBearerAuth()
@Controller('auth/api-tokens')
@Roles('owner')
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Get()
  async list(@CurrentUser() u: AuthUser) {
    return { items: await this.tokens.list(u.tenantId) };
  }

  @Post()
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateTokenDto) {
    return this.tokens.create(u.tenantId, u, dto);
  }

  @Delete(':id')
  revoke(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.tokens.revoke(u.tenantId, u, id);
  }
}
