import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { FileOcrService } from './file-ocr.service';

/** «Распознать текст» у файла (#5110): права — те же, что на скачивание самого файла. */
@ApiTags('files')
@ApiBearerAuth()
@Controller('file-text')
@Roles('owner', 'manager', 'member')
export class FileTextController {
  constructor(private readonly ocr: FileOcrService) {}

  @Get(':fileId')
  get(@CurrentUser() u: AuthUser, @Param('fileId') fileId: string) {
    return this.ocr.state(u.tenantId, { userId: u.userId, role: u.role }, fileId);
  }

  @Post(':fileId')
  recognize(@CurrentUser() u: AuthUser, @Param('fileId') fileId: string) {
    return this.ocr.recognize(u.tenantId, { userId: u.userId, role: u.role }, fileId);
  }
}
