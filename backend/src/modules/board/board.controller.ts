import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/auth/decorators';
import { AuthUser } from '../../common/auth/jwt.types';
import { BoardService } from './board.service';

@ApiTags('board')
@ApiBearerAuth()
@Controller('projects')
@Roles('owner', 'manager', 'member') // client — только через /api/portal
export class BoardController {
  constructor(private readonly board: BoardService) {}

  @Get(':id/board')
  getBoard(@CurrentUser() user: AuthUser, @Param('id') id: string, @Query('task') task?: string, @Query('recent') recent?: string) {
    // #5492: карточка по ссылке не ждёт всю доску — колонки и одна нужная задача
    return this.board.getBoard(user.tenantId, id, user.role, user.userId, task && /^\d{1,18}$/.test(task) ? task : undefined, recent === '1');
  }
}
