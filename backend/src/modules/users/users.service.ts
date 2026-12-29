import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { assertPasswordStrong } from '../../common/auth/password-policy';
import { AppException } from '../../common/http/app-exception';
import { RoleCode } from '../../common/auth/jwt.types';
import { PositionsRepository } from '../team/positions.repository';
import { GroupsRepository } from '../team/groups.repository';
import { isSkill } from '../team/skills';
import { AccountsRepository } from '../auth/accounts.repository';
import { UserRow, UsersRepository } from './users.repository';
import { isAssignableTeamRole, removesLastActiveOwner, Role } from './team-invariants';
import { afterLeave, assertMayLeave } from './leave-hooks';

export interface PublicUser {
  id: string;
  tenantId: string;
  email: string;
  fullName: string;
  role: string;
  isActive: boolean;
}

/**
 * Итог создания сотрудника. `usedExistingAccount` — у человека уже был глобальный аккаунт
 * (он состоит в другой организации), поэтому заданный сейчас пароль НЕ применён:
 * вход идёт по паролю аккаунта. Вызывающий обязан сказать об этом человеку.
 */
export interface CreateUserResult {
  user: PublicUser;
  usedExistingAccount: boolean;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role_code,
    isActive: row.is_active,
  };
}

@Injectable()
export class UsersService {
  constructor(
    private readonly repo: UsersRepository,
    private readonly positions: PositionsRepository,
    private readonly groups: GroupsRepository,
    private readonly accounts: AccountsRepository,
  ) {}

  findById(tenantId: string, id: string) {
    return this.repo.findById(tenantId, id);
  }

  /** Создание сотрудника (owner/manager). Роль client через команду не назначается. */
  /**
   * Принял приглашение — значит, пришёл работать сюда: следующий вход ведёт в это
   * пространство, а не в старое личное, заведённое при регистрации.
   */
  async rememberJoined(tenantId: string, userId: string): Promise<void> {
    const acc = await this.repo.accountIdOf(tenantId, userId);
    if (acc?.account_id) await this.repo.rememberTenant(String(acc.account_id), tenantId);
  }

  async createUser(
    tenantId: string,
    input: {
      email: string;
      password: string;
      fullName: string;
      role?: RoleCode;
      positionId?: string | null;
      groupIds?: string[];
    },
  ): Promise<CreateUserResult> {
    const role = input.role ?? 'member';
    if (!isAssignableTeamRole(role)) throw AppException.validation('Роль client не назначается через команду');
    const exists = await this.repo.findByEmail(tenantId, input.email);
    if (exists) throw AppException.conflict('Пользователь с таким email уже есть в организации');
    if (input.positionId && !(await this.positions.exists(tenantId, input.positionId))) {
      throw AppException.validation('Должность не найдена');
    }
    // Глобальный аккаунт: используем существующий (человек уже зарегистрирован) либо создаём.
    // ВАЖНО: пароль существующего аккаунта НЕ трогаем. Перезаписать его здесь означало бы,
    // что любой обладатель ссылки-приглашения может указать чужой e-mail и сменить чужой пароль.
    // Поэтому такой человек входит своим прежним паролем, а строка users получает хеш аккаунта.
    const existingAccount = await this.accounts.findByEmail(input.email);
    // новый пароль — по общим правилам; пароль существующего аккаунта здесь не задаётся
    if (!existingAccount) assertPasswordStrong(input.password, input.email);
    const account = existingAccount
      ?? (await this.accounts.create(input.email, await argon2.hash(input.password), input.fullName));
    const row = await this.repo.create({
      tenantId,
      email: input.email,
      passwordHash: account.password_hash,
      fullName: input.fullName,
      roleCode: role,
      accountId: account.id,
    });
    if (input.positionId) await this.repo.updateManaged(tenantId, row.id, { positionId: input.positionId });
    if (input.groupIds?.length) await this.groups.setUserGroups(tenantId, row.id, input.groupIds);
    return { user: toPublicUser(row), usedExistingAccount: !!existingAccount };
  }

  /** Создание client-пользователя портала (роль client + привязка к заказчику). Отдельно от команды. */
  async createClientUser(
    tenantId: string,
    input: { email: string; password: string; fullName: string; clientId: string },
  ): Promise<CreateUserResult> {
    const exists = await this.repo.findByEmail(tenantId, input.email);
    if (exists) throw AppException.conflict('Пользователь с таким email уже есть в организации');
    // пароль существующего аккаунта не трогаем — см. комментарий в createUser
    const existingAccount = await this.accounts.findByEmail(input.email);
    // новый пароль — по общим правилам; пароль существующего аккаунта здесь не задаётся
    if (!existingAccount) assertPasswordStrong(input.password, input.email);
    const account = existingAccount
      ?? (await this.accounts.create(input.email, await argon2.hash(input.password), input.fullName));
    const row = await this.repo.create({
      tenantId, email: input.email, passwordHash: account.password_hash, fullName: input.fullName,
      roleCode: 'client', accountId: account.id, clientId: input.clientId,
    });
    return { user: toPublicUser(row), usedExistingAccount: !!existingAccount };
  }

  /** Управление участником: роль/должность/группы/активность (owner/manager). */
  async updateUser(
    tenantId: string,
    id: string,
    patch: {
      roleCode?: Role; positionId?: string | null; groupIds?: string[]; isActive?: boolean;
      skills?: string[]; canReceiveAutoTasks?: boolean; autoAssignmentWeight?: number;
      reportsToUserId?: string | null;
    },
    actor?: { actorId: string; actorRole: string; leaveHandled?: boolean },
  ): Promise<PublicUser> {
    const target = await this.repo.findById(tenantId, id);
    if (!target) throw AppException.notFound('User not found');

    if (patch.roleCode !== undefined && !isAssignableTeamRole(patch.roleCode)) {
      throw AppException.validation('Недопустимая роль');
    }

    /**
     * Роль меняет только владелец.
     *
     * Раньше это мог и руководитель — то есть выдать себе роль владельца и получить доступ
     * к интеграциям (а там ключи чужих систем) и к расходам на ИИ. Заводить людей и править
     * их данные руководитель по-прежнему может: опасна именно смена роли.
     */
    if (patch.roleCode !== undefined && actor && actor.actorRole !== 'owner') {
      throw AppException.forbidden('Роль сотрудника меняет только владелец');
    }

    /**
     * Основателя не понижает никто, включая других владельцев.
     *
     * Владельцев может быть несколько — это и есть «помощник владельца». Но тот, кто завёл
     * компанию, не должен зависеть от того, кому он однажды выдал такие же права.
     */
    if (actor && (patch.roleCode !== undefined || patch.isActive === false)) {
      const founderId = await this.repo.founderId(tenantId);
      if (founderId && String(founderId) === String(id) && String(founderId) !== String(actor.actorId)) {
        throw AppException.forbidden('Основателя компании понизить нельзя');
      }
    }
    // инвариант последнего owner
    const activeOwners = await this.repo.countActiveOwners(tenantId);
    if (
      removesLastActiveOwner({
        targetIsActiveOwner: target.role_code === 'owner' && target.is_active,
        newRole: patch.roleCode,
        newActive: patch.isActive,
        activeOwnerCount: activeOwners,
      })
    ) {
      throw AppException.conflict('Это единственный владелец компании: его нельзя понизить в роли или отключить. Сначала назначьте владельцем другого сотрудника.');
    }
    // #5682: на человеке доступы компании — сначала окно «что будет с доступами»
    if (patch.isActive === false && target.is_active && !actor?.leaveHandled) await assertMayLeave(tenantId, id);
    if (patch.positionId && !(await this.positions.exists(tenantId, patch.positionId))) {
      throw AppException.validation('Должность не найдена');
    }
    // кому подчиняется: свой сотрудник, не он сам и без кольца «А → Б → А»
    if (patch.reportsToUserId) {
      if (String(patch.reportsToUserId) === String(id)) throw AppException.validation('Сотрудник не может подчиняться сам себе');
      const boss = /^\d+$/.test(String(patch.reportsToUserId)) ? await this.repo.findById(tenantId, String(patch.reportsToUserId)) : null;
      if (!boss || !boss.is_active) throw AppException.validation('Руководитель не найден среди сотрудников');
      if (await this.repo.reportsChainHas(tenantId, String(patch.reportsToUserId), String(id))) {
        throw AppException.validation('Так получится кольцо: этот руководитель сам подчиняется сотруднику');
      }
    }

    const updated = await this.repo.updateManaged(tenantId, id, {
      roleCode: patch.roleCode,
      positionId: patch.positionId,
      isActive: patch.isActive,
      reportsToUserId: patch.reportsToUserId,
    });
    if (patch.isActive === false && target.is_active && !actor?.leaveHandled) void afterLeave(tenantId, id);
    if (patch.groupIds !== undefined) await this.groups.setUserGroups(tenantId, id, patch.groupIds);
    // Направления и автоназначение (ТЗ-10, этап 3): чужие значения до базы не доходят.
    if (patch.skills !== undefined) {
      await this.repo.setSkills(tenantId, id, patch.skills.filter(isSkill).slice(0, 16));
    }
    if (patch.canReceiveAutoTasks !== undefined || patch.autoAssignmentWeight !== undefined) {
      await this.repo.setAutoAssignment(tenantId, id, {
        canReceive: patch.canReceiveAutoTasks,
        weight: patch.autoAssignmentWeight === undefined
          ? undefined
          : Math.min(2, Math.max(0.5, Number(patch.autoAssignmentWeight) || 1)),
      });
    }
    return toPublicUser(updated as UserRow);
  }

  /** Список команды с должностью и группами. */
  async list(tenantId: string) {
    const rows = await this.repo.listEnriched(tenantId);
    const byUser = await this.groups.groupsForUsers(tenantId); // одним запросом на всех, а не по запросу на человека
    return rows.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.full_name,
      role: u.role_code,
      isActive: u.is_active,
      positionId: u.position_id,
      positionName: u.position_name,
      positionLevel: u.position_level ?? null,
      reportsToUserId: u.reports_to_user_id ? String(u.reports_to_user_id) : null,
      // человека узнают по лицу: где показываем имя — показываем и аватар
      avatarUrl: u.avatar_file_id ? `/api/files/${u.avatar_file_id}` : null,
      groups: byUser.get(String(u.id)) ?? [],
      // Чем занимается и можно ли ставить задачи автоматически (ТЗ-10, этап 3).
      skills: (u.skills as string[]) ?? [],
      canReceiveAutoTasks: u.can_receive_auto_tasks !== false,
      autoAssignmentWeight: Number(u.auto_assignment_weight ?? 1),
    }));
  }
}
