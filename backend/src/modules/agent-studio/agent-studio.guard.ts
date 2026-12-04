import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { PcAuth, PcGuard } from '../pconsole/pc.guard';
import { looksLikeAgentToken, TOKEN_DENIED, tokenMayCall } from './agent-studio-rules';
import { AgentStudioService } from './agent-studio.service';

/**
 * #5127: вход в «Обучение агента» двумя путями — сессия консоли владельца (человек, роль
 * trainer, чувствительное — с кодом) или ключ qevo_agent_… (Claude Code; только чтение,
 * черновики и песочница — см. tokenMayCall). Ключ проверяется на каждый запрос: отзыв,
 * срок, статус и роль владельца ключа — свежие из базы.
 */
@Injectable()
export class AgentStudioGuard implements CanActivate {
  constructor(private readonly pcGuard: PcGuard, private readonly studio: AgentStudioService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header = String(req.headers?.authorization ?? '');
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!looksLikeAgentToken(bearer)) return this.pcGuard.canActivate(ctx);
    const acc = await this.studio.resolveToken(bearer);
    if (!acc) throw AppException.unauthorized('Ключ обучения не найден, отозван или истёк');
    if (!tokenMayCall(req.method, req.originalUrl ?? req.url)) throw AppException.forbidden(TOKEN_DENIED);
    const auth: PcAuth & { via: 'token' } = {
      accountId: acc.account_id, sessionId: `agent-token:${acc.token_id}`, email: acc.email, name: acc.full_name,
      app: 'owner', roles: acc.roles, perms: ['owner.agent'], via: 'token',
    };
    req.pc = auth;
    return true;
  }
}
