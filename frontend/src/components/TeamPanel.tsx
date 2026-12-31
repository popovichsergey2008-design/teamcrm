import './team-panel.css';
import { useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { Icon } from './Icon';
import { api, ApiError, request } from '../lib/api';
import { ASSIGNABLE_ROLES, roleLabel } from '../lib/labels';
import { MONETIZATION_ENABLED } from '../config';
import { useAuth } from '../state/auth';
import { SessionsList } from './SessionsList';
import type { OrgPolicy, SessionInfo } from '../lib/api';
import { toastSaved } from '../lib/notifications';
import { useEscape } from '../hooks/useEscape';
import { overlayProps } from '../lib/overlay';
import { OptionSelect } from './ui/option-select';
import { confirmAction } from './ui/dialog';
import { CareEmpty } from './care/CareEmpty';
import { CompanyBonusBlock } from './billing/CompanyBonusBlock';
import { TeamBonusBlock } from './billing/TeamBonusBlock';
import { lazyComponent } from '../lib/lazy';
import { billingApi, type BillingView } from '../lib/billing-api';
import { SeatCost } from './billing';
import { DirectionChips, directionLabel, useDirections } from './DirectionsPicker';
import { loadOrg, OrgStructure, OrgView } from './team/OrgStructure';
const VaultLeave = lazyComponent(() => import('../pages/vault/VaultLeave').then((m) => m.VaultLeave));

type Tab = 'people' | 'structure' | 'positions' | 'groups';
/** #4615, 23.10: уровни иерархии — набор фиксированный, названия должностей свои. */
const LEVELS: [string, string][] = [
  ['ceo', 'Руководитель компании'], ['head', 'Руководитель отдела'], ['deputy', 'Заместитель / тимлид'],
  ['specialist', 'Специалист'], ['intern', 'Стажёр'],
];
const levelOptions = LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>);
const roleOptions = ASSIGNABLE_ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>);

/** kind приходит из базы по-английски — в интерфейсе он не нужен в таком виде. */
const KIND_LABEL: Record<string, string> = { department: 'отдел', group: 'группа' };
const inGroup = (user: any, groupId: string) =>
  (user.groups ?? []).some((g: any) => String(g.id) === String(groupId));
const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return `${n} ${one}`;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
};

export function TeamPanel({ onClose }: { onClose: () => void }) {
  useEscape(onClose); // закрытие с клавиатуры, а не только крестиком
  // из чек-листа «Кто руководит направлениями?» приходят сразу во вкладку структуры
  // направления компании; «Фулстек» — только там, где есть разработка
  const directions = useDirections();
  const skillList = (own: string[]) => [...new Set([...directions.map((d) => d.code), ...(directions.some((d) => d.code === 'backend') ? ['fullstack'] : []), ...own, 'other'])]
    .map((code) => ({ code, label: directionLabel(code) }));
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get('tab') === 'structure' ? 'structure' : 'people'));
  const [org, setOrg] = useState<OrgView | null>(null);
  const [users, setUsers] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [rate, setRate] = useState<Record<string, string>>({});
  const [metrics, setMetrics] = useState<Record<string, any>>({});
  const [msg, setMsg] = useState('');
  const [invite, setInvite] = useState<{ email: string; link: string } | null>(null);
  const [links, setLinks] = useState<any[]>([]);
  const [linkForm, setLinkForm] = useState({ role: 'member', maxUses: '', expiresInDays: '' });
  const [newLink, setNewLink] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(() => new URLSearchParams(window.location.search).has('add'));
  // #5194: акция «+1 месяц за команду» — счётчик из «Тариф и оплата»
  const [teamBonus, setTeamBonus] = useState<BillingView['teamBonus']>(null);
  const [companyBonus, setCompanyBonus] = useState<BillingView['companyBonus']>(null);
  const loadBonus = () => { void billingApi.view().then((b) => { setTeamBonus(b.teamBonus); setCompanyBonus(b.companyBonus ?? null); }).catch(() => undefined); };
  /**
   * «Скопировать ссылку»: ссылка-приглашение для сотрудников. На сервере хранится только хеш —
   * созданную ссылку помним в браузере и отдаём снова, пока она включена; иначе создаём новую.
   */
  const copyJoinLink = async () => {
    const key = `qevo.teamBonusLink.${me?.tenantId ?? ''}`;
    let saved: { id: string; url: string } | null = null;
    try { saved = JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { saved = null; }
    const alive = saved && links.some((l) => String(l.id) === String(saved!.id) && l.is_active);
    let url = alive ? saved!.url : '';
    if (!url) {
      try {
        const r = await api.createInviteLink({ role: 'member' });
        url = `${window.location.origin}/?join=${r.token}`;
        localStorage.setItem(key, JSON.stringify({ id: r.id, url }));
        reload();
      } catch (e) { flash(e instanceof ApiError ? e.message : 'Не получилось создать ссылку'); return; }
    }
    try { await navigator.clipboard.writeText(url); toastSaved('Ссылка скопирована', 'Отправьте её коллегам — по ней они войдут в ваше пространство'); }
    catch { window.prompt('Скопируйте ссылку:', url); }
  };
  // сброс пароля сотруднику — только владелец (эндпоинт закрыт ролью owner)
  const { user: me } = useAuth();
  const [openUser, setOpenUser] = useState<string | null>(null);
  useEffect(() => { if (me?.role === 'owner' || me?.role === 'manager') loadBonus(); }, [me?.role]); // eslint-disable-line react-hooks/exhaustive-deps
  /*
    Устройства сотрудника (ТЗ-9): потерянный телефон или уволенный человек — сессия
    отзывается отсюда и гаснет сразу. Грузится по нажатию: список нужен редко.
  */
  const [devicesOf, setDevicesOf] = useState<{ userId: string; list: SessionInfo[] } | null>(null);
  const [policy, setPolicy] = useState<OrgPolicy | null>(null);
  useEffect(() => {
    if (me?.role === 'owner') api.orgPolicy().then(setPolicy).catch(() => undefined);
  }, [me?.role]);
  const savePolicy = async (next: Partial<OrgPolicy>) => {
    try { setPolicy(await api.setOrgPolicy(next)); toastSaved(); } catch { /* показал бы toast, но ошибка редкая */ }
  };
  const [devicesBusy, setDevicesBusy] = useState(false);
  const showDevices = async (userId: string) => {
    if (devicesOf?.userId === userId) { setDevicesOf(null); return; }
    setDevicesBusy(true);
    try { setDevicesOf({ userId, list: await api.employeeSessions(userId) }); }
    catch { setDevicesOf({ userId, list: [] }); }
    finally { setDevicesBusy(false); }
  };
  const revokeDevice = async (userId: string, sessionId: string | null) => {
    setDevicesBusy(true);
    try {
      if (sessionId) await api.revokeEmployeeSession(userId, sessionId); else await api.revokeEmployeeSessions(userId);
      setDevicesOf({ userId, list: await api.employeeSessions(userId) });
    } finally { setDevicesBusy(false); }
  };
  const [reset, setReset] = useState<{ userId: string; link: string; alsoAffectsOrgs: string[] } | null>(null);

  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 2500); };
  const reload = async () => {
    setUsers(await api.listUsers().catch(() => []));
    setPositions(await api.listPositions().catch(() => []));
    setGroups(await api.listGroups().catch(() => []));
    setLinks(await api.listInviteLinks().catch(() => []));
    setOrg(await loadOrg().catch(() => null));
  };
  /** Кому подчиняется по умолчанию (руководитель отдела) — подпись в выборе «Подчиняется». */
  const managerName = (id: string) => {
    const m = org?.people.find((p) => p.id === String(id))?.managerId;
    return m ? org?.people.find((p) => p.id === m)?.name ?? '' : '';
  };
  useEffect(() => { reload(); }, []);

  // --- people ---
  const [nu, setNu] = useState({ email: '', fullName: '', password: '', role: 'member', positionId: '' });
  const addUser = async () => {
    if (!nu.email || !nu.fullName || nu.password.length < 8) return flash('Заполните email, имя, пароль (≥8)');
    try {
      await api.createUser({ ...nu, positionId: nu.positionId || undefined });
      setNu({ email: '', fullName: '', password: '', role: 'member', positionId: '' });
      flash('Сотрудник создан'); reload();
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  const patchUser = async (id: string, patch: any) => {
    try { await api.updateUser(id, patch); reload(); }
    catch (e) {
      // #5682: на сотруднике доступы компании — сначала окно, кому их передать
      const who = users.find((x) => String(x.id) === String(id));
      if (who && e instanceof ApiError && (e.details as { vaultLeave?: boolean } | undefined)?.vaultLeave) { setLeaving({ id: String(id), fullName: who.fullName }); return; }
      flash(e instanceof ApiError ? e.message : 'Ошибка');
    }
  };
  const [leaving, setLeaving] = useState<{ id: string; fullName: string } | null>(null);
  const saveRate = async (userId: string) => {
    const v = Number(rate[userId]); if (!v || v <= 0) return;
    try { await api.createRate({ userId, hourlyRate: v }); flash('Ставка сохранена'); } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  const loadMetrics = async (userId: string) => {
    const [v, l] = await Promise.all([api.getVelocity(userId), api.getLoad(userId)]);
    setMetrics((m) => ({ ...m, [userId]: { v, l } }));
  };

  // --- invite ---
  const [inv, setInv] = useState({ email: '', role: 'member', positionId: '' });
  const sendInvite = async () => {
    if (!inv.email) return flash('Укажите email');
    try {
      const r = await api.createInvite({ email: inv.email, role: inv.role, positionId: inv.positionId || undefined });
      setInvite({ email: r.email, link: `${window.location.origin}/?invite=${r.token}` });
      setInv({ email: '', role: 'member', positionId: '' });
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  /** Выдать сотруднику ссылку на смену пароля. Пароль задаёт он сам — владелец его не видит. */
  const makeResetLink = async (userId: string) => {
    try {
      const r = await api.createPasswordResetLink(userId);
      setReset({ userId, link: `${window.location.origin}/?reset=${r.token}`, alsoAffectsOrgs: r.alsoAffectsOrgs });
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  // --- многоразовая ссылка ---
  const createLink = async () => {
    try {
      const r = await api.createInviteLink({
        role: linkForm.role,
        maxUses: linkForm.maxUses ? Number(linkForm.maxUses) : undefined,
        expiresInDays: linkForm.expiresInDays ? Number(linkForm.expiresInDays) : undefined,
      });
      setNewLink(`${window.location.origin}/?join=${r.token}`);
      setLinkForm({ role: 'member', maxUses: '', expiresInDays: '' });
      reload();
    } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  const deleteLink = async (id: string) => {
    try { await api.deleteInviteLink(id); reload(); } catch { /* */ }
  };

  // --- positions ---
  const [newPos, setNewPos] = useState('');
  const [newLevel, setNewLevel] = useState('specialist');
  const addPos = async () => {
    if (!newPos.trim()) return;
    try { await request('POST', '/positions', { name: newPos.trim(), level: newLevel }); setNewPos(''); reload(); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };
  /** Переименовать или сменить уровень: по уровню подбор понимает, кто руководит. */
  const savePos = async (id: string, patch: { name?: string; level?: string }) => {
    try { await request('PATCH', `/positions/${id}`, patch); toastSaved(); reload(); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Не сохранилось'); reload(); }
  };
  const movePos = async (i: number, dir: -1 | 1) => {
    const ids = positions.map((p) => String(p.id));
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setPositions(ids.map((id) => positions.find((p) => String(p.id) === id)));
    try { await request('POST', '/positions/reorder', { ids }); } catch { reload(); }
  };
  const removePos = async (p: any) => {
    const n = Number(p.holders ?? 0);
    if (!(await confirmAction({
      title: `Удалить должность «${p.name}»?`,
      description: n ? `Её занимают ${plural(n, 'человек', 'человека', 'человек')} — у них должность станет пустой.` : undefined,
      danger: true,
    }))) return;
    try { await api.deletePosition(p.id); reload(); } catch (e) { flash(e instanceof ApiError ? e.message : 'Не удалось удалить'); }
  };

  // --- groups ---
  const [newGroup, setNewGroup] = useState({ name: '', kind: 'group' });
  const addGroup = async () => { if (!newGroup.name.trim()) return; try { await api.createGroup({ name: newGroup.name.trim(), kind: newGroup.kind }); setNewGroup({ name: '', kind: 'group' }); reload(); } catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); } };

  /** Удаление спрашивает подтверждение: раньше промах по кнопке молча сносил отдел с людьми. */
  const removeGroup = async (id: string, name: string, count: number) => {
    const warn = count > 0 ? ` В ней ${plural(count, 'человек', 'человека', 'человек')} — они останутся в системе, но потеряют это подразделение.` : '';
    if (!(await confirmAction({ title: `Удалить «${name}»?`, description: warn.trim() || undefined, danger: true }))) return;
    try { await api.deleteGroup(id); await reload(); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Не удалось удалить группу'); }
  };

  // Состав группы берём из списка сотрудников: он и так приходит с их группами,
  // поэтому обе вкладки показывают одно и то же и не расходятся между собой.
  const membersOf = (groupId: string) => users.filter((u) => inGroup(u, groupId));
  const [busyGroup, setBusyGroup] = useState('');
  /** Добавить/убрать человека в группе. Обе вкладки зовут это же — правки видны сразу везде. */
  const toggleMembership = async (groupId: string, userId: string, isMember: boolean) => {
    setBusyGroup(`${groupId}:${userId}`);
    try {
      if (isMember) await api.removeGroupMember(groupId, userId);
      else await api.addGroupMember(groupId, userId);
      await reload();
    } catch (e) {
      flash(e instanceof ApiError ? e.message : 'Не удалось изменить состав группы');
    } finally { setBusyGroup(''); }
  };

  /*
    #4615: руководитель и направления отдела. Задача из быстрой команды по направлению
    (бэкенд, контент, дизайн…) уходит руководителю того отдела, где отмечено направление.
  */
  const saveGroup = async (id: string, patch: { leadUserId?: string | null; directions?: string[]; parentId?: string | null }) => {
    setGroups((list) => list.map((g) => (String(g.id) !== String(id) ? g : {
      ...g,
      ...(patch.leadUserId !== undefined ? { lead_user_id: patch.leadUserId } : {}),
      ...(patch.directions ? { directions: patch.directions } : {}),
      ...(patch.parentId !== undefined ? { parent_id: patch.parentId } : {}),
    })));
    try { await request('PATCH', `/groups/${id}`, patch); toastSaved(); setOrg(await loadOrg().catch(() => null)); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Не удалось сохранить отдел'); await reload(); }
  };
  /** Заместитель / тимлид отдела: ему уходят задачи, которые раздаёт сам руководитель. */
  const toggleDeputy = async (groupId: string, userId: string, on: boolean) => {
    setBusyGroup(`${groupId}:${userId}`);
    try { await request('PATCH', `/groups/${groupId}/members/${userId}`, { role: on ? 'member' : 'deputy' }); await reload(); }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Не сохранилось'); }
    finally { setBusyGroup(''); }
  };
  const departments = groups.filter((g) => g.kind === 'department');
  const noLeads = departments.length === 0 || !departments.some((g) => g.lead_user_id);

  return (
    <div className="drawer-overlay" {...overlayProps(onClose)}>
      <aside className="drawer team-panel" onClick={(e) => e.stopPropagation()}>
        {leaving && <VaultLeave user={leaving} onClose={() => setLeaving(null)} onDone={() => { setLeaving(null); reload(); }} />}
        <div className="drawer-head"><h3><Icon name="users" size={18} /> Команда</h3><button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose} title="Закрыть"><Icon name="close" /></button></div>
        {/*
          Кто здесь распоряжается — сказано прямо.

          Раздел открывают редко, и через месяц никто не помнит, почему у сотрудника
          нет кнопки «добавить». Одна строка снимает половину вопросов.
        */}
        <p className="dim team-who">
          Заводить и менять сотрудников могут владелец и руководитель. Сотрудники этот
          раздел не открывают вовсе, сброс пароля — только у владельца.
        </p>
        <div className="tabs">
          <button className={`tab ${tab === 'people' ? 'active' : ''}`} onClick={() => setTab('people')}>Сотрудники</button>
          <button className={`tab ${tab === 'structure' ? 'active' : ''}`} onClick={() => setTab('structure')}>Структура</button>
          <button className={`tab ${tab === 'positions' ? 'active' : ''}`} onClick={() => setTab('positions')}>Должности</button>
          <button className={`tab ${tab === 'groups' ? 'active' : ''}`} onClick={() => setTab('groups')}>Отделы и группы</button>
        </div>
        {msg && <div className="dim">{msg}</div>}

        {tab === 'structure' && <OrgStructure org={org} onChanged={reload} />}

        {tab === 'people' && (
          <>
            <div className="panel-toolbar">
              <div className="drawer-section-title" style={{ margin: 0 }}>Сотрудники ({users.length})</div>
              <button className="ui-btn ui-btn-primary ui-btn-sm team-add-btn" onClick={() => setShowAdd((v) => !v)}>{showAdd ? 'Скрыть' : '＋ Добавить людей'}</button>
            </div>

            {showAdd && (
              <div className="add-area">
                <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>Выберите подходящий способ:</div>
                <SeatCost />

                <div className="drawer-section-title"><Icon name="link" size={14} /> Ссылка для многих</div>
                <div className="add-user">
                  <div className="dim" style={{ fontSize: 12 }}>Одна ссылка — много участников (для чата/рассылки). Каждый вводит свои данные. Лимит и срок — по желанию.</div>
                  <div className="drawer-grid2">
                    {/* Подписи ролей общие на всё приложение: здесь стояли свои
                        («Участник», «Менеджер»), и одна и та же роль называлась в
                        двух местах по-разному. */}
                    <OptionSelect className="input" value={linkForm.role} onChange={(e) => setLinkForm({ ...linkForm, role: e.target.value })}>
                      {ASSIGNABLE_ROLES.filter((r) => r.value !== 'owner')
                        .map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                    </OptionSelect>
                    <input className="input" type="number" min={1} placeholder="Лимит входов" value={linkForm.maxUses} onChange={(e) => setLinkForm({ ...linkForm, maxUses: e.target.value })} />
                  </div>
                  <input className="input" type="number" min={1} placeholder="Срок действия, дней" value={linkForm.expiresInDays} onChange={(e) => setLinkForm({ ...linkForm, expiresInDays: e.target.value })} />
                  <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={createLink}>Создать ссылку</button>
                  {newLink && (
                    <div className="invite-box">
                      Ссылка (можно раздать многим):
                      <input className="input" readOnly value={newLink} onFocus={(e) => e.currentTarget.select()} />
                    </div>
                  )}
                </div>
                {links.length > 0 && links.map((l) => (
                  <div key={l.id} className={`team-row ${l.is_active ? '' : 'team-inactive'}`}>
                    <div className="team-head">
                      <span>
                        {roleLabel(l.role_code)} · вошло {l.uses}{l.max_uses ? ` из ${l.max_uses}` : ''}
                        {!l.is_active && <span className="ui-badge ui-badge-neutral">отключена</span>}
                        {l.expires_at && <span className="dim" style={{ fontSize: 11 }}> · до {new Date(l.expires_at).toLocaleDateString()}</span>}
                      </span>
                      {l.is_active && <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => deleteLink(l.id)}>Отключить</button>}
                    </div>
                  </div>
                ))}

                <div className="drawer-section-title"><Icon name="mail" size={14} /> Приглашение одному</div>
                <div className="add-user">
                  <div className="dim" style={{ fontSize: 12 }}>Персональная ссылка на конкретный email (одноразовая).</div>
                  <input className="input add-user-input" placeholder="Email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} />
                  <div className="drawer-grid2">
                    <OptionSelect className="input" value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}>{roleOptions}</OptionSelect>
                    <OptionSelect className="input" value={inv.positionId} onChange={(e) => setInv({ ...inv, positionId: e.target.value })}><option value="">— должность —</option>{positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect>
                  </div>
                  <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={sendInvite}>Создать приглашение</button>
                  {invite && (
                    <div className="invite-box">
                      Ссылка для {invite.email}:
                      <input className="input" readOnly value={invite.link} onFocus={(e) => e.currentTarget.select()} />
                    </div>
                  )}
                </div>

                <div className="drawer-section-title">⌨️ Создать вручную</div>
                <div className="add-user">
                  <div className="dim" style={{ fontSize: 12 }}>Сразу задать пароль (без письма-приглашения).</div>
                  <input className="input add-user-input" placeholder="Имя" value={nu.fullName} onChange={(e) => setNu({ ...nu, fullName: e.target.value })} />
                  <input className="input add-user-input" placeholder="Email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} />
                  <input className="input add-user-input" type="password" placeholder="Пароль (≥8)" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} />
                  <div className="drawer-grid2">
                    <OptionSelect className="input" value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>{roleOptions}</OptionSelect>
                    <OptionSelect className="input" value={nu.positionId} onChange={(e) => setNu({ ...nu, positionId: e.target.value })}><option value="">— должность —</option>{positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect>
                  </div>
                  <button className="ui-btn ui-btn-primary ui-btn-sm" style={{ width: '100%' }} onClick={addUser}>Добавить сотрудника</button>
                </div>
              </div>
            )}

            {/* #5494 п. 2: люди — коротким списком, настройки человека по нажатию */}
            {users.map((u) => (
              <div key={u.id} className={`team-row team-person ${u.isActive ? '' : 'team-inactive'}`}>
                <button type="button" className="team-person-head" aria-expanded={openUser === u.id} onClick={() => setOpenUser((v) => (v === u.id ? null : u.id))}>
                  <span className="team-person-name"><b>{u.fullName}</b>{!u.isActive && <span className="ui-badge ui-badge-neutral">неактивен</span>}
                    <span className="dim">{[roleLabel(u.role), u.positionName].filter(Boolean).join(' · ')}</span></span>
                  <Icon name={openUser === u.id ? 'chevron-up' : 'chevron-down'} size={16} />
                </button>
                {openUser === u.id && (<>
                <div className="drawer-grid2">
                  <OptionSelect className="input" value={u.role} onChange={(e) => patchUser(u.id, { role: e.target.value })}>{roleOptions}</OptionSelect>
                  <OptionSelect className="input" value={u.positionId ?? ''} aria-label={`Должность: ${u.fullName}`} onChange={(e) => patchUser(u.id, { positionId: e.target.value || null })}><option value="">— должность —</option>{positions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect>
                </div>
                {/* #4615, 23.10: кому подчиняется — по умолчанию руководитель его отдела */}
                <label className="field team-boss">
                  <span className="dim">Подчиняется</span>
                  <OptionSelect
                    className="input"
                    value={u.reportsToUserId ?? ''}
                    aria-label={`Кому подчиняется ${u.fullName}`}
                    onChange={(e) => patchUser(u.id, { reportsToUserId: e.target.value || null })}
                  >
                    <option value="">{u.reportsToUserId ? 'по отделу' : `по отделу${managerName(u.id) ? ` — ${managerName(u.id)}` : ' — не задан'}`}</option>
                    {users.filter((x) => String(x.id) !== String(u.id) && x.isActive).map((x) => <option key={x.id} value={String(x.id)}>{x.fullName}</option>)}
                  </OptionSelect>
                </label>
                {/*
                  Чем человек занимается (ТЗ-10, этап 3).

                  Должность называют как угодно — «Разработчик», «Специалист», — и по
                  ней нельзя понять, бэкенд это или контент. Направления отмечают
                  галочками из общего списка: по ним ИИ подбирает исполнителя, и они же
                  уходят в подсказку модели. Несколько сразу — обычное дело.
                */}
                <div className="chip-row" style={{ marginTop: 6 }}>
                  {skillList(u.skills ?? []).map(({ code, label }) => {
                    const on = (u.skills ?? []).includes(code);
                    return (
                      <button
                        key={code}
                        className={`group-chip ${on ? 'group-chip-on' : ''}`}
                        title={on ? `Убрать «${label}»` : `Отметить «${label}»`}
                        onClick={() => patchUser(u.id, {
                          skills: on ? (u.skills ?? []).filter((s: string) => s !== code) : [...(u.skills ?? []), code],
                        })}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
                {/*
                  «ИИ может ставить задачи» — выключатель для тех, кому автоматические
                  поручения не нужны: руководителя, стажёра, человека в отпуске.
                  По умолчанию включено у всех — иначе функция молчит, пока владелец
                  не пройдёт по всей команде руками.
                */}
                <label className="team-auto">
                  <input
                    type="checkbox"
                    checked={u.canReceiveAutoTasks !== false}
                    onChange={(e) => patchUser(u.id, { canReceiveAutoTasks: e.target.checked })}
                  />
                  <span>ИИ может предлагать его исполнителем</span>
                </label>
                {/* Группы правятся прямо здесь: думают о них обычно от человека
                    («куда его определить»), а не от списка отделов. */}
                {groups.length > 0 && (
                  <div className="chip-row" style={{ marginTop: 6 }}>
                    {groups.map((g) => {
                      const has = inGroup(u, g.id);
                      return (
                        <button
                          key={g.id}
                          className={`group-chip ${has ? 'group-chip-on' : ''}`}
                          disabled={busyGroup === `${g.id}:${u.id}`}
                          onClick={() => toggleMembership(g.id, u.id, has)}
                          title={has ? `Убрать из «${g.name}»` : `Добавить в «${g.name}»`}
                        >
                          {g.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="team-rate">
                  {MONETIZATION_ENABLED && (
                    <>
                      <input className="input" type="number" placeholder="₽/час" value={rate[u.id] ?? ''} onChange={(e) => setRate((r) => ({ ...r, [u.id]: e.target.value }))} />
                      <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => saveRate(u.id)}>Ставка</button>
                    </>
                  )}
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => loadMetrics(u.id)}>Метрики</button>
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => patchUser(u.id, { isActive: !u.isActive })}>{u.isActive ? 'Деактив.' : 'Вкл.'}</button>
                  {me?.role === 'owner' && (
                    <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => makeResetLink(u.id)} title="Выдать ссылку на смену пароля">Сброс пароля</button>
                  )}
                  {String(u.id) !== String(me?.id ?? '') && (
                    <button className="ui-btn ui-btn-ghost ui-btn-sm" disabled={devicesBusy} onClick={() => void showDevices(u.id)} title="Где сотрудник вошёл: телефоны и браузеры; отзыв гасит сессию сразу">
                      Устройства
                    </button>
                  )}
                </div>
                {devicesOf && devicesOf.userId === u.id && (
                  <div className="invite-box">
                    <div className="team-head">
                      <b>Устройства и сессии</b>
                      {devicesOf.list.length > 0 && (
                        <button className="ui-btn ui-btn-ghost ui-btn-sm" disabled={devicesBusy} onClick={() => void revokeDevice(u.id, null)}>
                          Выйти везде
                        </button>
                      )}
                    </div>
                    <SessionsList sessions={devicesOf.list} busy={devicesBusy} onRevoke={(id) => void revokeDevice(u.id, id)} />
                  </div>
                )}
                {reset && reset.userId === u.id && (
                  <div className="invite-box">
                    Ссылка на смену пароля (действует 2 часа, одноразовая). Передайте её сотруднику — пароль он задаст сам:
                    <input className="input" readOnly value={reset.link} onFocus={(e) => e.currentTarget.select()} />
                    {reset.alsoAffectsOrgs.length > 0 && (
                      <div className="error-text" style={{ fontSize: 12 }}>
                        <Icon name="alert" size={13} /> Пароль общий для всех организаций этого человека — смена затронет также: {reset.alsoAffectsOrgs.join(', ')}.
                      </div>
                    )}
                    <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setReset(null)}>Скрыть</button>
                  </div>
                )}
                {metrics[u.id] && (
                  <div className="dim team-metrics">
                    Скорость {Number(metrics[u.id].v.velocity).toFixed(3)} · закрыто {metrics[u.id].v.closedTasks} · загрузка {metrics[u.id].l.queueHours} ч / {metrics[u.id].l.effectiveCapacityHours}ч
                  </div>
                )}
                </>)}
              </div>
            ))}
            {/* #5595 п. 6: условия бонуса и забота — под списком, сверху «Добавить людей» */}
            <CareEmpty k="badge" />
            {/* #5194 п. 3: акция «+1 месяц за команду» — владельцу и руководителю */}
            {companyBonus && <CompanyBonusBlock bonus={companyBonus} />}
            {teamBonus && (me?.role === 'owner' || me?.role === 'manager') && (
              <TeamBonusBlock view="team" bonus={teamBonus} canInvite onChanged={loadBonus}
                onInvite={() => setShowAdd(true)} onCopyLink={() => void copyJoinLink()} />
            )}
            {/*
              Политика безопасности на телефонах сотрудников (ТЗ-9): что видно в push на
              экране блокировки и как быстро приложение запирается. Владелец задаёт нижнюю
              границу — сотрудник может только ужесточить у себя.
            */}
            {me?.role === 'owner' && policy && (
              <details className="invite-box team-policy">
                <summary><b>Телефоны сотрудников: уведомления и блокировка</b></summary>
                <div className="drawer-grid2">
                  <label className="field">
                    <span className="dim">Что показывать в уведомлении на заблокированном экране</span>
                    <OptionSelect className="input" value={policy.pushPrivacy} onChange={(e) => void savePolicy({ pushPrivacy: e.target.value as OrgPolicy['pushPrivacy'] })}>
                      <option value="hide">только «есть новое»</option>
                      <option value="sender_only">заголовок без текста</option>
                      <option value="full">заголовок и текст</option>
                    </OptionSelect>
                  </label>
                  <label className="field">
                    <span className="dim">Блокировка биометрией — не мягче, чем</span>
                    <OptionSelect className="input" value={policy.minLockPolicy} onChange={(e) => void savePolicy({ minLockPolicy: e.target.value as OrgPolicy['minLockPolicy'] })}>
                      <option value="off">на усмотрение сотрудника</option>
                      <option value="15">через 15 минут в фоне</option>
                      <option value="5">через 5 минут в фоне</option>
                      <option value="1">через минуту в фоне</option>
                      <option value="immediately">сразу, как свернули</option>
                    </OptionSelect>
                  </label>
                </div>
              </details>
            )}
          </>
        )}

        {tab === 'positions' && (
          <>
            {/*
              #4615, 23.10: должности компании — свои названия («Тимлид фронтенда»,
              «Арт-директор»), у каждой уровень иерархии из короткого списка. По уровню
              QEVO понимает, кто руководит, и ставит задачи по структуре.
            */}
            <p className="dim">
              Названия — свои, уровень — из списка: по нему QEVO понимает, кто кем руководит.
            </p>
            <div className="pos-new">
              <input className="input" placeholder="Новая должность, например «Тимлид фронтенда»" aria-label="Название новой должности" value={newPos} onChange={(e) => setNewPos(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addPos()} />
              <OptionSelect className="input" value={newLevel} aria-label="Уровень новой должности" onChange={(e) => setNewLevel(e.target.value)}>{levelOptions}</OptionSelect>
              <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={addPos}>Добавить</button>
            </div>
            {positions.map((p, i) => (
              <div key={p.id} className="team-row pos-row">
                <input
                  className="input"
                  defaultValue={p.name}
                  key={`${p.id}:${p.name}`}
                  aria-label={`Название должности «${p.name}»`}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== p.name) void savePos(p.id, { name: v }); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                />
                <OptionSelect className="input" value={p.level ?? 'specialist'} aria-label={`Уровень должности «${p.name}»`} onChange={(e) => void savePos(p.id, { level: e.target.value })}>{levelOptions}</OptionSelect>
                <span className="pos-row-tools">
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" disabled={i === 0} onClick={() => void movePos(i, -1)} title="Выше" aria-label={`Поднять «${p.name}»`}><Icon name="arrow-up" size={14} /></button>
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" disabled={i === positions.length - 1} onClick={() => void movePos(i, 1)} title="Ниже" aria-label={`Опустить «${p.name}»`}><Icon name="arrow-down" size={14} /></button>
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => void removePos(p)}>Удалить</button>
                </span>
              </div>
            ))}
            <div className="drawer-section-title">Кто пишет новости</div>
            {/*
              Право публиковать новости — на должности, а не на человеке: при смене
              пресс-секретаря оно переезжает вместе с должностью, и не надо вспоминать,
              кому его когда-то выдали персонально. Раздаёт владелец.
            */}
            <p className="dim">
              Отметьте должности, которым доверено публиковать новости компании
              (пресс-секретарь, помощник руководителя). Руководители публикуют всегда.
            </p>
            {positions.map((p) => (
              <div key={p.id} className="team-row team-head">
                <span>{p.name}</span>
                <span className="team-rate">
                  <label className="notify-row" title="Может публиковать новости компании">
                    <input
                      type="checkbox"
                      checked={!!p.can_post_news}
                      disabled={me?.role !== 'owner'}
                      onChange={async (e) => {
                        try { await api.setPositionNewsRight(p.id, e.target.checked); reload(); }
                        catch (err) { flash(err instanceof ApiError ? err.message : 'Не удалось изменить'); }
                      }}
                    />
                    Пишет новости
                  </label>
                </span>
              </div>
            ))}
          </>
        )}

        {tab === 'groups' && (
          <>
            <div className="add-user" style={{ marginBottom: 12 }}>
              <input className="input add-user-input" placeholder="Название группы/отдела" value={newGroup.name} onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })} />
              <div className="team-rate">
                <OptionSelect className="input" value={newGroup.kind} onChange={(e) => setNewGroup({ ...newGroup, kind: e.target.value })}><option value="group">группа</option><option value="department">отдел</option></OptionSelect>
                <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={addGroup}>Создать</button>
              </div>
            </div>
            {noLeads && (me?.role === 'owner' || me?.role === 'manager') && (
              <div className="tv2-callout tv2-callout-warn" role="note" style={{ marginBottom: 12, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                <Icon name="alert" size={15} />
                <span>
                  Ни у одного отдела нет руководителя. Назначьте отделу руководителя и отметьте направления — тогда задачи
                  из быстрой команды будут сами уходить руководителю: программистские — в программирование, контент — в контент.
                </span>
              </div>
            )}
            {groups.length === 0 && (
              <EmptyState
                compact
                icon="users"
                title="Групп пока нет"
                hint="Отделы и группы нужны, чтобы понимать, кто чем занимается: рядом с именем в чатах видно подразделение человека. Создайте первую формой выше."
              />
            )}

            {groups.map((g) => {
              const members = membersOf(g.id);
              const outside = users.filter((u) => !inGroup(u, g.id));
              return (
                <div key={g.id} className="team-row">
                  <div className="team-head">
                    <span>
                      {g.name} <span className="ui-badge ui-badge-neutral">{KIND_LABEL[g.kind] ?? g.kind}</span>{' '}
                      <span className="dim">{plural(members.length, 'человек', 'человека', 'человек')}</span>
                    </span>
                    <button
                      className="ui-btn ui-btn-ghost ui-btn-sm"
                      onClick={() => removeGroup(g.id, g.name, members.length)}
                      title="Удалить группу"
                    >
                      Удалить
                    </button>
                  </div>

                  {g.kind === 'department' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, margin: '6px 0 8px' }}>
                      <label className="dim" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        Руководитель
                        <OptionSelect
                          className="input"
                          value={g.lead_user_id ? String(g.lead_user_id) : ''}
                          aria-label={`Руководитель отдела «${g.name}»`}
                          onChange={(e) => void saveGroup(g.id, { leadUserId: e.target.value || null })}
                        >
                          <option value="">не выбран</option>
                          {users.map((u) => <option key={u.id} value={String(u.id)}>{u.fullName}</option>)}
                        </OptionSelect>
                      </label>
                      {/* #4615, 23.10: тимлиды/заместители и вышестоящий отдел */}
                      {members.some((u) => String(u.id) !== String(g.lead_user_id ?? '')) && (
                        <div className="dept-extra">
                          <span className="dim">Заместители / тимлиды — им уходят задачи, которые раздаёт сам руководитель</span>
                          <div className="chip-row">
                            {members.filter((u) => String(u.id) !== String(g.lead_user_id ?? '')).map((u) => {
                              const on = (u.groups ?? []).some((x: any) => String(x.id) === String(g.id) && x.role === 'deputy');
                              return (
                                <button
                                  key={u.id}
                                  className={`group-chip ${on ? 'group-chip-on' : ''}`}
                                  aria-pressed={on}
                                  disabled={busyGroup === `${g.id}:${u.id}`}
                                  onClick={() => void toggleDeputy(g.id, u.id, on)}
                                  title={on ? `Снять: ${u.fullName} — не тимлид` : `${u.fullName} — тимлид / заместитель`}
                                >
                                  {u.fullName}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                      {departments.length > 1 && (
                        <label className="dim" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          Входит в отдел
                          <OptionSelect
                            className="input"
                            value={g.parent_id ? String(g.parent_id) : ''}
                            aria-label={`Вышестоящий отдел для «${g.name}»`}
                            onChange={(e) => void saveGroup(g.id, { parentId: e.target.value || null })}
                          >
                            <option value="">— верхний уровень —</option>
                            {departments.filter((x) => String(x.id) !== String(g.id)).map((x) => <option key={x.id} value={String(x.id)}>{x.name}</option>)}
                          </OptionSelect>
                        </label>
                      )}
                      <div className="dim">Направления — задачи по ним уходят руководителю</div>
                      <DirectionChips value={g.directions ?? []} label={`Направления отдела «${g.name}»`} onChange={(next) => void saveGroup(g.id, { directions: next })} />
                    </div>
                  )}

                  {members.length === 0
                    ? <div className="dim group-empty">Пока никого — добавьте сотрудников списком ниже.</div>
                    : (
                      <div className="chip-row">
                        {members.map((u) => (
                          <button
                            key={u.id}
                            className="member-chip"
                            disabled={busyGroup === `${g.id}:${u.id}`}
                            onClick={() => toggleMembership(g.id, u.id, true)}
                            title={`Убрать ${u.fullName} из «${g.name}»`}
                          >
                            <span className="avatar-xs avatar-ph">{u.fullName[0]?.toUpperCase()}</span>
                            {u.fullName}
                            <Icon name="close" size={11} />
                          </button>
                        ))}
                      </div>
                    )}

                  {/* Выбор из списка сразу добавляет: отдельная кнопка «+» только добавляла шаг,
                      на котором забывали нажать. В списке — лишь те, кого в группе ещё нет. */}
                  {outside.length > 0 && (
                    <OptionSelect
                      className="input group-add"
                      value=""
                      onChange={(e) => e.target.value && toggleMembership(g.id, e.target.value, false)}
                    >
                      <option value="">+ добавить сотрудника…</option>
                      {outside.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
                    </OptionSelect>
                  )}
                </div>
              );
            })}
          </>
        )}
      </aside>
    </div>
  );
}
