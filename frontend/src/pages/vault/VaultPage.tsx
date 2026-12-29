import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { SkeletonList } from '../../components/Skeleton';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { confirmAction, promptText } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { navigate } from '../../lib/router';
import { useAuth } from '../../state/auth';
import { vaultApi, type VBoard, type VItem } from '../../lib/vault-api';
import { errText, LogDialog, MarkBadge } from './parts';
import { RightsDialog, VaultCompany } from './VaultAdmin';
import { VaultCard } from './VaultCard';
import { VaultForm } from './VaultForm';
import './vault.css';

const SAMPLES: Record<string, string> = {
  mail: 'почта компании, общий ящик отдела', google: 'Google Аккаунт, Google Диск, Аналитика', yandex: 'Яндекс ID, Яндекс Диск, Метрика', seo: 'Keys.so, Ahrefs, Топвизор',
  social: 'ВКонтакте, Telegram-канал, Дзен, TenChat', messengers: 'Telegram, WhatsApp Business, MAX', ads: 'VK Реклама, Яндекс Директ', hosting: 'хостинг, домен, админка сайта', other: 'банк, доставка, бухгалтерия',
};
type Filter = 'personal' | 'stale' | 'missing' | 'change' | null;
const FILTERS = { personal: (i: VItem) => i.risk, stale: (i: VItem) => i.stale, missing: (i: VItem) => i.missing, change: (i: VItem) => !!i.changeAfter };

/** #5682, волна 1: «Доступы» — все доступы компании по разделам, с пометками, правами и журналом. */
export function VaultPage({ sectionId, itemId }: { sectionId?: string; itemId?: string }) {
  const { user } = useAuth();
  const [b, setB] = useState<VBoard | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>(null);
  const [card, setCard] = useState<string | null>(null);
  const [form, setForm] = useState<{ item?: VItem } | null>(null);
  const [win, setWin] = useState<'rights' | 'company' | 'log' | null>(null);
  const load = useCallback(() => vaultApi.board().then((r) => { setB(r); setErr(''); }).catch((e) => setErr(errText(e))), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setFilter(null); setQ(''); }, [sectionId]);
  // #5698: уведомление ведёт прямо на карточку — /vault/раздел/карточка
  useEffect(() => { if (itemId) { setForm(null); setCard(itemId); void load(); } }, [itemId, load]);
  // на телефоне разделы — строкой: выбранный должен быть на экране
  const ready = !!b;
  useEffect(() => { document.querySelector('.va-nav-item[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }, [sectionId, ready]);

  const section = b?.sections.find((s) => s.id === sectionId);
  const inSection = useMemo(() => (b?.items ?? []).filter((i) => !section || i.sectionId === section.id), [b, section]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase(); const digits = t.replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7');
    return inSection.filter((i) => (!filter || FILTERS[filter](i)) && (!t || [i.service, i.login, i.url, ...i.contacts.map((c) => c.value)].some((v) => v?.toLowerCase().includes(t))
      || (digits.length >= 4 && i.contacts.some((c) => c.kind === 'phone' && c.value.replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7').includes(digits)))));
  }, [inSection, filter, q]);
  const boss = user?.role === 'owner' || user?.role === 'manager';

  if (err && !b) return <div className="page va-page"><p className="error va-pad">{err}</p></div>;
  if (!b) return <div className="page va-page"><div className="va-pad"><SkeletonList rows={6} /></div></div>;
  if (!b.enabled) return <div className="page va-page"><EmptyState icon="lock" title="Раздел «Доступы» пока закрыт" hint="Откроем после проверки безопасности." /></div>;

  const go = (id?: string) => navigate({ section: 'vault', tab: id });
  const count = (id: string) => b.items.filter((i) => i.sectionId === id).length;
  const add = async () => {
    const name = await promptText({ title: 'Новый раздел', singleLine: true, placeholder: 'CRM и телефония' });
    if (!name?.trim()) return;
    try { const r = await vaultApi.addSection(name); await load(); go(r.id); } catch (e) { setErr(errText(e)); }
  };
  const rename = async () => {
    const name = await promptText({ title: 'Переименовать раздел', singleLine: true, defaultValue: section!.name });
    if (!name?.trim() || name === section!.name) return;
    try { await vaultApi.renameSection(section!.id, name); await load(); } catch (e) { setErr(errText(e)); }
  };
  const drop = async () => {
    if (!(await confirmAction({ title: `Удалить раздел «${section!.name}»?`, confirmLabel: 'Удалить', danger: true }))) return;
    try { await vaultApi.delSection(section!.id); await load(); go(); } catch (e) { setErr(errText(e)); }
  };
  const canAdd = section ? section.can.edit : b.sections.some((s) => s.can.edit);
  const stat = (key: Filter, n: number, text: string, warn = false) => (
    <button type="button" className={`va-stat${warn && n ? ' va-stat-warn' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(filter === key ? null : key)}><b>{n}</b><span>{text}</span></button>);
  const contacts = (i: VItem, k: 'email' | 'phone') => {
    const l = i.contacts.filter((c) => c.kind === k);
    return l.length ? l.map((c) => <div key={c.id} className="va-cell"><span>{c.value}</span><MarkBadge c={c} /></div>) : <Badge>{k === 'email' ? 'почта не указана' : 'телефон не указан'}</Badge>;
  };
  const change = inSection.filter(FILTERS.change).length;
  const missing = inSection.filter(FILTERS.missing).length;
  return (
    <div className="page va-page">
      <nav className="va-nav" aria-label="Разделы доступов">
        <button type="button" className="va-nav-item" aria-current={!section ? 'page' : undefined} onClick={() => go()}><span>Все доступы</span><span className="dim">{b.items.length}</span></button>
        {b.sections.map((s) => <button key={s.id} type="button" className="va-nav-item" aria-current={section?.id === s.id ? 'page' : undefined} onClick={() => go(s.id)}><span>{s.name}</span><span className="dim">{count(s.id)}</span></button>)}
        {b.canAddSection && <button type="button" className="va-nav-item va-nav-add" onClick={() => void add()}>+ Новый раздел</button>}
      </nav>
      <div className="va-main">
        <header className="va-head"><h2>{section?.name ?? 'Все доступы'}</h2>
          <div className="va-acts">
            {section?.canManage && <><Button variant="outline" size="sm" onClick={() => setWin('rights')}>Права</Button><Button variant="ghost" size="sm" onClick={() => void rename()}>Переименовать</Button>
              {!count(section.id) && <Button variant="ghost" size="sm" onClick={() => void drop()}>Удалить раздел</Button>}</>}
            {!section && boss && <Button variant="outline" size="sm" onClick={() => setWin('company')}>Что считать корпоративным</Button>}
            {!section && b.owner && <Button variant="outline" size="sm" onClick={() => setWin('log')}>Журнал</Button>}
            {canAdd && <Button variant="primary" size="sm" onClick={() => setForm({})}>+ Добавить доступ</Button>}
          </div></header>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="va-stats">
          <button type="button" className="va-stat" aria-pressed={!filter} onClick={() => setFilter(null)}><b>{inSection.length}</b><span>{section ? 'доступов в разделе' : 'доступов всего'}</span></button>
          {stat('personal', inSection.filter(FILTERS.personal).length, 'коды или восстановление идут на личные номера или почты', true)}
          {stat('stale', inSection.filter(FILTERS.stale).length, 'пароль не меняли больше 6 месяцев', true)}
        </div>
        {change > 0 && <div className="va-note va-note-bad va-flat" role="status"><b>После ухода сотрудников осталось сменить паролей: {change}.</b>{' '}
          <button type="button" className="va-link" aria-pressed={filter === 'change'} onClick={() => setFilter(filter === 'change' ? null : 'change')}>{filter === 'change' ? 'Показать все' : 'Показать, какие'}</button></div>}
        {!change && b.afterLeave && <p className="dim va-flat">После ухода сотрудников менять больше нечего: все пароли сменены.</p>}
        {!!missing && <button type="button" className="va-link" aria-pressed={filter === 'missing'} onClick={() => setFilter(filter === 'missing' ? null : 'missing')}>Не указаны почта или телефон: {missing}</button>}
        {!section && <Input leading={<Icon name="search" size={16} />} aria-label="Поиск по доступам" placeholder="Сервис, логин, почта или телефон" value={q} onChange={(e) => setQ(e.target.value)} />}
        {!inSection.length
          ? <EmptyState icon="lock" title={canAdd ? 'Добавьте первый доступ' : 'Доступов пока нет'} hint={section?.code && SAMPLES[section.code] ? `Например: ${SAMPLES[section.code]}` : !b.sections.length ? 'Права на разделы выдаёт владелец пространства.' : undefined} />
          : !rows.length ? <p className="dim">Ничего не нашлось.</p>
            : <div className="va-table-wrap"><table className="va-table va-stack">
              <thead><tr><th>Сервис</th><th>Почта для входа и восстановления</th><th>Телефон для кодов</th><th>Владелец доступа</th></tr></thead>
              <tbody>{rows.map((i) => (
                <tr key={i.id}><td><button type="button" className="va-name" onClick={() => setCard(i.id)}>{i.service}</button>{i.login && <div className="dim va-small">логин: {i.login}</div>}
                  {!section && <div className="dim va-small">{b.sections.find((s) => s.id === i.sectionId)?.name}</div>}{i.changeAfter ? <Badge tone="danger">сменить пароль: ушёл сотрудник</Badge> : i.stale && <Badge tone="warn">пора сменить пароль</Badge>}</td>
                  <td>{contacts(i, 'email')}</td><td>{contacts(i, 'phone')}</td><td>{i.owner.name}{!i.owner.active && <> <Badge tone="danger">отключён</Badge></>}</td></tr>))}</tbody>
            </table></div>}
      </div>
      {card && !form && <VaultCard id={card} sectionName={b.sections.find((s) => s.id === b.items.find((i) => i.id === card)?.sectionId)?.name ?? 'Доступы'} onEdit={(item) => setForm({ item })} onChanged={() => void load()} onClose={() => { setCard(null); if (itemId) go(sectionId); }} />}
      {form && <VaultForm item={form.item} sections={b.sections} sectionId={section?.id} me={String(user?.id ?? '')} canCompany={boss} strict={b.strict} onClose={() => setForm(null)} onSaved={(i) => { setForm(null); setCard(i.id); void load(); }} />}
      {win === 'rights' && section && <RightsDialog section={section} isOwner={b.owner} onChanged={() => void load()} onClose={() => setWin(null)} />}
      {win === 'company' && <VaultCompany onChanged={() => void load()} onClose={() => setWin(null)} />}
      {win === 'log' && <LogDialog onClose={() => setWin(null)} />}
    </div>
  );
}
