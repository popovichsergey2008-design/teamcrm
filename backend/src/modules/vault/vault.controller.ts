import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsObject, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { VaultLeaveService } from './vault-leave.service';
import { VaultService } from './vault.service';

const ID = /^\d{1,18}$/;
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

class ContactDto {
  @IsIn(['email', 'phone']) kind!: 'email' | 'phone';
  @IsString() @MaxLength(200) value!: string;
  @IsOptional() @IsBoolean() isPersonal?: boolean;
  @IsOptional() @Matches(ID) personalUserId?: string | null;
}
class ItemDto {
  @IsOptional() @Matches(ID) sectionId?: string;
  @IsOptional() @IsString() @MaxLength(160) service?: string;
  @IsOptional() @IsString() @MaxLength(500) url?: string | null;
  @IsOptional() @IsString() @MaxLength(200) login?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) password?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) note?: string | null;
  @IsOptional() @Matches(ID) ownerUserId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @Matches(ID, { each: true }) userIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ContactDto) contacts?: ContactDto[];
}
class CheckDto { @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ContactDto) contacts!: ContactDto[] }
class RevealDto { @IsIn(['show', 'copy']) how!: 'show' | 'copy' }
class ConfirmDto { @IsOptional() @IsString() @MaxLength(256) password?: string; @IsOptional() @IsString() @MaxLength(32) code?: string }
class NameDto { @trim() @IsString() @IsNotEmpty({ message: 'Напишите название раздела' }) @MaxLength(80) name!: string }
class GrantDto {
  @IsOptional() @Matches(ID) userId?: string;
  @IsOptional() @IsIn(['manager', 'member']) role?: 'manager' | 'member';
  @IsBoolean() list!: boolean; @IsBoolean() reveal!: boolean; @IsBoolean() edit!: boolean;
}
class ResponsibleDto { @IsOptional() @Matches(ID) userId?: string | null }
class CompanyDto {
  @IsIn(['domain', 'email', 'phone']) kind!: 'domain' | 'email' | 'phone';
  @IsString() @MaxLength(200) value!: string;
  @IsOptional() @IsString() @MaxLength(120) label?: string | null;
}
class LeaveDto { @IsObject() owners!: Record<string, string>; @IsBoolean() createTask!: boolean }

const num = (v: string | undefined) => { if (v !== undefined && !ID.test(v)) throw AppException.notFound('Не найдено'); return v as string; };

/** #5682: раздел «Доступы». Пароль отдаёт ровно одна ручка — `items/:id/reveal`. */
@ApiTags('vault')
@ApiBearerAuth()
@Controller('vault')
@Roles('owner', 'manager', 'member')
export class VaultController {
  constructor(private readonly vault: VaultService, private readonly leaving: VaultLeaveService) {}

  @Get('nav') nav(@CurrentUser() u: AuthUser) { return this.vault.nav(u); }
  @Get() @Header('Cache-Control', 'no-store') board(@CurrentUser() u: AuthUser) { return this.vault.board(u); }
  @Get('log') @Header('Cache-Control', 'no-store')
  log(@CurrentUser() u: AuthUser, @Query('before') before?: string) { return this.vault.journal(u, undefined, num(before)); }
  @Post('check') @HttpCode(200) check(@CurrentUser() u: AuthUser, @Body() d: CheckDto) { return this.vault.check(u, d.contacts); }
  @Post('confirm') @HttpCode(200) confirm(@CurrentUser() u: AuthUser, @Body() d: ConfirmDto) { return this.vault.confirm(u, d); }

  @Get('company') company(@CurrentUser() u: AuthUser) { return this.vault.company(u); }
  @Post('company') @HttpCode(200) addCompany(@CurrentUser() u: AuthUser, @Body() d: CompanyDto) { return this.vault.addCompany(u, d); }
  @Delete('company/:id') delCompany(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.vault.removeCompany(u, num(id)); }

  @Post('sections') addSection(@CurrentUser() u: AuthUser, @Body() d: NameDto) { return this.vault.addSection(u, d.name); }
  @Patch('sections/:id') rename(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: NameDto) { return this.vault.renameSection(u, num(id), d.name); }
  @Delete('sections/:id') delSection(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.vault.removeSection(u, num(id)); }
  @Get('sections/:id/grants') grants(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.vault.grants(u, num(id)); }
  @Put('sections/:id/grants') setGrant(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: GrantDto) {
    return this.vault.setGrant(u, num(id), { userId: d.userId, role: d.role }, d);
  }
  @Put('sections/:id/responsible') responsible(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: ResponsibleDto) {
    return this.vault.setResponsible(u, num(id), d.userId ?? null);
  }

  @Post('items') create(@CurrentUser() u: AuthUser, @Body() d: ItemDto) { return this.vault.create(u, d); }
  @Get('items/:id') @Header('Cache-Control', 'no-store') one(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.vault.one(u, num(id)); }
  @Patch('items/:id') update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: ItemDto) { return this.vault.update(u, num(id), d); }
  @Delete('items/:id') remove(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.vault.remove(u, num(id)); }
  @Post('items/:id/reveal') @HttpCode(200) @Header('Cache-Control', 'no-store')
  reveal(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() d: RevealDto) { return this.vault.reveal(u, num(id), d.how); }
  @Post('items/:id/changed') @HttpCode(200) changed(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.vault.changedToday(u, num(id)); }
  @Get('items/:id/log') @Header('Cache-Control', 'no-store')
  itemLog(@CurrentUser() u: AuthUser, @Param('id') id: string, @Query('before') before?: string) { return this.vault.journal(u, num(id), num(before)); }

  @Get('leave/:userId') plan(@CurrentUser() u: AuthUser, @Param('userId') id: string) { return this.leaving.plan(u, num(id)); }
  @Post('leave/:userId') @HttpCode(200) leave(@CurrentUser() u: AuthUser, @Param('userId') id: string, @Body() d: LeaveDto) {
    if (Object.entries(d.owners).some(([k, v]) => !ID.test(k) || !ID.test(String(v)))) throw AppException.validation('Новый владелец указан неверно');
    return this.leaving.leave(u, num(id), d);
  }
}
