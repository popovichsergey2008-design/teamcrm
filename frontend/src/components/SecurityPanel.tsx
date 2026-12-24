import { useEffect, useState } from 'react';
import { en } from '../lib/locale';
import { Icon } from './Icon';
import { EmptyState } from './EmptyState';
import { api, ApiError, ApiTokenRow, SecurityMember, SecurityPolicy } from '../lib/api';
import { PERMISSION_GROUPS, permissionTitle } from '../lib/permissions';
import { useEscape } from '../hooks/useEscape';
import { roleLabel } from '../lib/labels';
import { OptionSelect } from './ui/option-select';

type Tab = 'people' | 'policy' | 'audit' | 'reveals' | 'api';

/**
 * Центр безопасности (ТЗ «Централизованная система безопасности»).
 *
 * Четыре вкладки отвечают на четыре вопроса владельца: кто что может, какие правила
 * действуют в компании, что происходило и кто смотрел контакты клиентов.
 *
 * Здесь нарочно нет ничего, что бы «защищало» само по себе: каждая галочка — это
 * запись в базе, которую сервер проверяет на каждом действии. Интерфейс лишь
 * показывает и меняет правила, а не охраняет данные.
 */
/** Названия событий журнала: человек читает фразу, а не «client.created» (#5517 п. 12). */
const AUDIT_LABEL: Record<string, string> = {
  'auth.login': en('Вход', 'Login'),
  'auth.login_failed': 'Неверный пароль',
  'auth.login_locked': 'Вход закрыт после серии неверных паролей',
  'auth.registered': 'Регистрация',
  'auth.email_verified': 'Почта подтверждена',
  'auth.password_changed': 'Пароль изменён',
  'auth.password_reset_requested': 'Запрошена смена пароля по почте',
  'auth.password_reset': 'Пароль сменён по ссылке',
  'auth.mfa_enabled': 'Включён вход по коду',
  'auth.mfa_disabled': 'Выключен вход по коду',
  'auth.mfa_failed': 'Неверный код при входе',
  'auth.mfa_recovery_used': 'Вход по резервному коду',
  'auth.mfa_recovery_regenerated': 'Выданы новые резервные коды',
  'client.created': 'Клиент создан', 'client.deleted': 'Клиент удалён', 'client.merged': 'Клиенты объединены', 'client.exported': 'Клиенты выгружены в файл',
  'client.imported': 'Клиенты загружены из файла', 'client.owner_changed': 'Сменён ответственный за клиента', 'client.file_attached': 'К клиенту приложен файл',
  'contact.revealed': 'Открыты контакты клиента', 'workload.override': 'Задача поставлена, хотя человек перегружен', 'permission.changed': 'Изменены права',
  'role.assigned': 'Изменена роль', 'role.deleted': 'Роль удалена', 'security.policy.changed': 'Изменены правила безопасности', 'secretary.settings.changed': 'Изменены настройки ИИ-агента',
  'secretary.proposal.executed': 'Выполнено предложение ИИ-агента', 'task.deleted': 'Задача удалена', 'task.restored': 'Задача восстановлена', 'task.permanently_deleted': 'Задача удалена навсегда',
  'task.audio_proof.created': 'К задаче приложен фрагмент созвона', 'task.audio_proof.viewed': 'Прослушан фрагмент созвона', 'task.audio_proof.revoked': 'Фрагмент созвона убран',
  'support.access.granted': 'Службе заботы открыт доступ', 'support.access.viewed': 'Служба заботы смотрела пространство', 'support.access.revoked': 'Доступ службы заботы закрыт', 'support.diagnostics.viewed': 'Служба заботы смотрела диагностику',
  'radar.rebalance.executed': 'Задачи перераспределены', 'radar.changes_exported': 'Изменения задач выгружены в файл', 'radar.action.proposed': 'Предложено действие в «Пульсе»', 'radar.action.executed': 'Выполнено действие в «Пульсе»', 'radar.action.failed': 'Действие в «Пульсе» не выполнено',
};
/** Незнакомое событие — словами из кода, а не точками: «chat.export_done» → «Chat export done». */
const auditLabel = (code: string) => AUDIT_LABEL[code] ?? code.replace(/[._]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
/** С чем связано событие; служебных «user 7» не показываем — имя человека, а у остального — слово и номер. */
const AUDIT_RESOURCE: Record<string, string> = { task: 'задача', client: 'клиент', project: 'проект', chat: 'чат', meeting: 'встреча', file: 'файл', role: 'роль' };
function auditResource(a: { resource_type?: string | null; resource_id?: string | null }, members: SecurityMember[]): string {
  if (a.resource_type === 'user') { const m = members.find((x) => String(x.id) === String(a.resource_id)); return m ? ` · ${m.full_name}` : ''; }
  const word = AUDIT_RESOURCE[String(a.resource_type ?? '')];
  return word && a.resource_id ? ` · ${word} #${a.resource_id}` : '';
}

export function SecurityPanel({ onClose }: { onClose: () => void }) {
  useEscape(onClose);
  const [tab, setTab] = useState<Tab>('people');
  const [members, setMembers] = useState<SecurityMember[]>([]);
  // #5340: руководитель без права «Безопасность» видел «Сотрудников нет» при команде из трёх
  const [peopleDenied, setPeopleDenied] = useState(false);
  const [policy, setPolicy] = useState<SecurityPolicy | null>(null);
  const [audit, setAudit] = useState<any[]>([]);
  const [reveals, setReveals] = useState<any[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [perms, setPerms] = useState<Record<string, { allowed: boolean }>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // #5127: ключи доступа по API — для внешних помощников (Claude руководителя обучает бота)
  const [tokens, setTokens] = useState<ApiTokenRow[]>([]);
  const [tokenName, setTokenName] = useState('');
  const [freshToken, setFreshToken] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const loadTokens = () => { api.apiTokens().then((r) => setTokens(r.items)).catch(() => undefined); };
  useEffect(() => { if (tab === 'api') loadTokens(); }, [tab]);
  const createToken = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.createApiToken(tokenName.trim());
      setFreshToken({ name: r.name, token: r.token });
      setTokenName('');
      setCopied(false);
      loadTokens();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Ключ не выдан'); }
    finally { setBusy(false); }
  };
  const revokeToken = async (id: string) => {
    if (!window.confirm('Отозвать ключ? Помощник, который им пользуется, сразу потеряет доступ.')) return;
    try { await api.revokeApiToken(id); loadTokens(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Ключ не отозван'); }
  };
  const copyToken = async () => {
    if (!freshToken) return;
    try { await navigator.clipboard.writeText(freshToken.token); setCopied(true); } catch { setCopied(false); }
  };
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '');

  const loadPeople = () => {
    api.securityRoles()
      .then((r) => { setMembers(r.members); setPeopleDenied(false); })
      .catch((e) => {
        if (e instanceof ApiError && e.code === 'FORBIDDEN') { setPeopleDenied(true); return; }
        setErr(e instanceof ApiError ? e.message : 'Список сотрудников не загрузился');
      });
  };

  useEffect(() => {
    api.securityPolicy().then(setPolicy).catch(() => undefined);
    loadPeople();
  }, []);

  useEffect(() => {
    if (tab === 'audit' && !audit.length) {
      api.securityAudit().then((r) => setAudit(r.items)).catch(() => undefined);
    }
    if (tab === 'reveals' && !reveals.length) {
      api.contactReveals().then((r) => setReveals(r.items)).catch(() => undefined);
    }
  }, [tab, audit.length, reveals.length]);

  /** Открыть карточку человека: показываем его ИТОГОВЫЕ права, а не только поправки. */
  const openMember = async (id: string) => {
    setOpen(id); setErr('');
    try {
      const r = await api.memberPermissions(id);
      setPerms(r.permissions as Record<string, { allowed: boolean }>);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Права не загрузились'); }
  };

  const toggle = async (permission: string, allowed: boolean) => {
    if (!open) return;
    setBusy(true); setErr('');
    setPerms((p) => ({ ...p, [permission]: { allowed } }));
    try {
      const r = await api.setMemberPermissions(open, { [permission]: { allowed } });
      setPerms(r.permissions as Record<string, { allowed: boolean }>);
      loadPeople();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не сохранилось');
      void openMember(open);
    } finally { setBusy(false); }
  };

  const savePolicy = async (patch: Record<string, unknown>) => {
    setErr('');
    try { setPolicy(await api.saveSecurityPolicy(patch)); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Политика не сохранилась'); }
  };

  const member = members.find((m) => String(m.id) === String(open));

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <aside className="drawer drawer-wide" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3><Icon name="lock" size={18} /> Безопасность</h3>
          <button className="drawer-close" onClick={onClose} title="Закрыть" aria-label="Закрыть">
            <Icon name="close" size={20} />
          </button>
        </div>

        <div className="tabs">
          {([['people', 'Люди и права'], ['policy', 'Правила компании'], ['audit', 'Журнал'], ['reveals', 'Просмотры контактов'], ['api', 'Доступ по API']] as [Tab, string][])
            .map(([key, label]) => (
              <button key={key} className={`tab${tab === key ? ' active' : ''}`} onClick={() => setTab(key)}>{label}</button>
            ))}
        </div>

        {err && <div className="error-text">{err}</div>}

        {tab === 'people' && !open && (
          <div className="sec-list">
            <div className="dim" style={{ fontSize: 12 }}>
              Нажмите на человека, чтобы посмотреть и изменить его права. Ограничение
              действует поверх роли: «руководитель, но без контактов и интеграций».
            </div>
            {members.map((m) => (
              <button key={m.id} className="sec-member" onClick={() => void openMember(String(m.id))}>
                <span className="sec-member-name">{m.full_name}</span>
                <span className="dim">{roleLabel(m.base_role)}{m.role_name ? ` · ${m.role_name}` : ''}</span>
                {m.limited > 0 && <span className="ui-badge ui-badge-warn">ограничений: {m.limited}</span>}
                {m.mfa_enabled === false && m.base_role !== 'client' && <span className="ui-badge">без входа по коду</span>}
              </button>
            ))}
            {!members.length && (peopleDenied
              ? <EmptyState compact icon="lock" title="Нет прав на просмотр" hint="Права сотрудников меняет владелец пространства." />
              : <EmptyState compact icon="users" title="Сотрудников нет" hint="Пригласите команду в разделе «Команда»." />)}
          </div>
        )}

        {tab === 'people' && open && (
          <div className="sec-perms">
            <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setOpen(null)}>
              <Icon name="chevron-left" size={14} /> Ко всем сотрудникам
            </button>
            <div className="drawer-section-title">{member?.full_name ?? 'Сотрудник'}</div>
            <div className="dim" style={{ fontSize: 12 }}>
              Галочка — итоговое право человека. Снимая её, вы ограничиваете именно его,
              роль остаётся прежней. Выдать право, которого нет у вас, нельзя.
            </div>

            {PERMISSION_GROUPS.map((g) => (
              <div key={g.title} className="sec-group">
                <div className="drawer-section-title">{g.title}</div>
                {g.items.map((key) => (
                  <label key={key} className="notify-row" style={{ cursor: busy ? 'default' : 'pointer' }}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={perms[key]?.allowed === true}
                      onChange={(e) => void toggle(key, e.target.checked)}
                    />
                    <span>{permissionTitle(key)}</span>
                  </label>
                ))}
              </div>
            ))}
          </div>
        )}

        {tab === 'api' && (
          <div className="sec-policy">
            <div className="drawer-section">
              <div className="drawer-section-title">Ключи доступа по API</div>
              <p className="dim">
                Для внешних помощников — например, Claude у руководителя, который обучает QEVO-бота.
                Ключ действует от вашего имени и открывает только бота (навыки, память, быстрые ответы,
                отчёты по расписанию, вопросы), знания и Инфоцентр проектов, а также чтение задач, проектов и команды.
                Оплата, права, безопасность и удаление данных ключу закрыты. Ключ показывается один раз.
              </p>
              <div className="field">
                <label>Название ключа</label>
                <input className="input" value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="Например: Claude Бориса" maxLength={120} />
              </div>
              <div>
                <button className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy || tokenName.trim().length < 2} onClick={() => void createToken()}>Выдать ключ</button>
              </div>
              {freshToken && (
                <div className="sec-group">
                  <div><b>Ключ «{freshToken.name}»</b> — скопируйте сейчас, больше он не покажется:</div>
                  <code style={{ display: 'block', wordBreak: 'break-all', padding: '6px 0' }}>{freshToken.token}</code>
                  <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => void copyToken()}>{copied ? 'Скопировано' : 'Скопировать'}</button>
                  <p className="dim">
                    Как пользоваться: к запросам на https://app.qevo.one/api/… добавить заголовок
                    {' '}<code>Authorization: Bearer &lt;ключ&gt;</code>. Описание маршрутов бота — у Сергея.
                  </p>
                </div>
              )}
              <div className="sec-list">
                {!tokens.length && <span className="dim">Ключей ещё нет.</span>}
                {tokens.map((t) => (
                  <div key={t.id} className="sec-audit">
                    <span className="sec-audit-event">{t.name}</span>
                    <span className="dim">
                      …{t.token_hint} · от имени {t.user_name ?? 'сотрудника'} · выдан {when(t.created_at)}
                      {t.expires_at ? ` · до ${when(t.expires_at)}` : ''}
                      {t.revoked_at ? ' · отозван' : t.last_used_at ? ` · использован ${when(t.last_used_at)}` : ' · ещё не использовался'}
                    </span>
                    {!t.revoked_at && (
                      <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => void revokeToken(t.id)}>Отозвать</button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'policy' && policy && (
          <div className="sec-policy">
            <div className="drawer-section">
              <div className="drawer-section-title">Контакты клиентов</div>
              <label className="notify-row" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policy.contacts.defaultAccess === 'masked'}
                  onChange={(e) => void savePolicy({ contacts: { ...policy.contacts, defaultAccess: e.target.checked ? 'masked' : 'full' } })}
                />
                <span>
                  Прятать контакты, показывать по нажатию
                  <span className="dim" style={{ display: 'block', fontSize: 12 }}>
                    Телефон и почта приходят замазанными с сервера — полного значения нет даже в ответе.
                  </span>
                </span>
              </label>
              <label className="notify-row" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policy.contacts.requireReason}
                  onChange={(e) => void savePolicy({ contacts: { ...policy.contacts, requireReason: e.target.checked } })}
                />
                <span>Спрашивать, зачем нужен контакт</span>
              </label>
              <div className="field">
                <label>Через сколько снова прятать</label>
                <OptionSelect
                  className="input"
                  value={String(policy.contacts.revealTtlSeconds)}
                  onChange={(e) => void savePolicy({ contacts: { ...policy.contacts, revealTtlSeconds: Number(e.target.value) } })}
                >
                  <option value="60">через минуту</option>
                  <option value="300">через 5 минут</option>
                  <option value="900">через 15 минут</option>
                </OptionSelect>
              </div>
            </div>

            <div className="drawer-section">
              <div className="drawer-section-title">Задачи</div>
              <label className="notify-row" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policy.tasks.deleteMode === 'owner_only'}
                  onChange={(e) => void savePolicy({ tasks: { ...policy.tasks, deleteMode: e.target.checked ? 'owner_only' : 'permission' } })}
                />
                <span>Удалять задачи может только владелец</span>
              </label>
              <label className="notify-row" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={policy.tasks.protectClosed}
                  onChange={(e) => void savePolicy({ tasks: { ...policy.tasks, protectClosed: e.target.checked } })}
                />
                <span>
                  Не удалять завершённые
                  <span className="dim" style={{ display: 'block', fontSize: 12 }}>
                    История сделанного остаётся в проекте; такие задачи уходят в архив, а не в корзину.
                  </span>
                </span>
              </label>
            </div>

            <div className="drawer-section">
              <div className="drawer-section-title">Интеграции</div>
              <div className="field">
                <label>Кому открыты внешние системы</label>
                <OptionSelect
                  className="input"
                  value={policy.integrations.mode}
                  onChange={(e) => void savePolicy({ integrations: { ...policy.integrations, mode: e.target.value } })}
                >
                  <option value="all">Разрешены</option>
                  <option value="allow_list">Только разрешённые владельцем</option>
                  <option value="off">Запрещены</option>
                </OptionSelect>
              </div>
            </div>

            <div className="drawer-section">
              <div className="drawer-section-title">{en('Вход', 'Login')}</div>
              <div className="field">
                <label>Двухфакторная проверка</label>
                <OptionSelect
                  className="input"
                  value={policy.twoFactor}
                  onChange={(e) => void savePolicy({ twoFactor: e.target.value })}
                >
                  <option value="off">Выключена</option>
                  <option value="optional">По желанию сотрудника</option>
                  <option value="required_for_admins">Обязательна для руководителей</option>
                  <option value="required_for_all">Обязательна для всех</option>
                </OptionSelect>
                <span className="dim" style={{ fontSize: 12 }}>
                  Каждый включает вход по коду сам: «Профиль» → «Безопасность». Если правило обязательное, а код не
                  включён, после входа человек увидит только экран настройки. Кто ещё без кода — видно в «Людях и правах».
                </span>
              </div>
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div className="sec-list">
            {!audit.length && <EmptyState compact icon="list" title="Пока пусто" hint="Здесь появятся входы, изменения прав, удаления и раскрытия контактов." />}
            {audit.map((a) => (
              <div key={a.id} className="sec-audit">
                <span className="sec-audit-event">{auditLabel(a.event_type)}</span>
                <span className="dim">
                  {a.actor_name ?? 'система'} · {new Date(a.created_at).toLocaleString('ru-RU')}
                  {auditResource(a, members)}
                </span>
              </div>
            ))}
          </div>
        )}

        {tab === 'reveals' && (
          <div className="sec-list">
            <div className="dim" style={{ fontSize: 12 }}>
              Кто и когда открывал контакты клиентов. Запись появляется при каждом раскрытии.
            </div>
            {!reveals.length && <EmptyState compact icon="eye" title="Контакты не открывали" hint="Пока никто не запрашивал доступ." />}
            {reveals.map((r) => (
              <div key={r.id} className="sec-audit">
                <span className="sec-audit-event">{r.user_name ?? 'сотрудник'}</span>
                <span className="dim">
                  {r.client_name} · {r.field} · {new Date(r.created_at).toLocaleString('ru-RU')}
                  {r.reason ? ` · ${r.reason}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </aside>
    </div>
  );
}
