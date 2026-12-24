import { TimeField } from './TimeField';
import { tzHuman } from '../lib/timezones';
import { useEffect, useState } from 'react';
import { api, ApiError, request } from '../lib/api';
import { overlayProps } from '../lib/overlay';
import { navigate } from '../lib/router';
import { toastSaved } from '../lib/notifications';
import { Icon } from './Icon';

/**
 * #5228, А4: «Настройки → ИИ-помощь». Мои настройки — у каждого; пространство — владелец и
 * руководители. Качество — только по пространству и функции, без разбивки по людям.
 */
interface Mine { catcherOn: boolean; meetingOn: boolean; selfOn: boolean; frequency: 'rare' | 'normal' | 'often'; workEnd: string | null; timezone: string; spaceOff: boolean }
interface Space {
  allOff: boolean; clientChats: boolean; excludedChats: string[]; excludedProjects: string[];
  chats: { id: string; name: string }[]; projects: { id: string; name: string }[];
  quality: { feature: string; open: number; share: { yes: number; no: number; decided: number } | null }[];
}

const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0' };

export function AiHelpPanel({ canManage, onClose }: { canManage: boolean; onClose: () => void }) {
  const [mine, setMine] = useState<Mine | null>(null);
  const [space, setSpace] = useState<Space | null>(null);
  const [chats, setChats] = useState<{ id: string; name: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    request<Mine>('GET', '/catcher/settings').then(setMine).catch((e) => setErr(e instanceof ApiError ? e.message : 'Не загрузилось'));
    if (!canManage) return;
    request<Space>('GET', '/catcher/space').then(setSpace).catch(() => undefined);
    api.listChats().then((l: any) => setChats((Array.isArray(l) ? l : l?.items ?? []).filter((c: any) => c.kind !== 'dm' && c.kind !== 'self').map((c: any) => ({ id: String(c.id), name: c.title || 'Чат' })))).catch(() => undefined);
    api.listProjects().then((l: any) => setProjects((Array.isArray(l) ? l : l?.items ?? []).map((p: any) => ({ id: String(p.id), name: p.name })))).catch(() => undefined);
  }, [canManage]);

  const saveMine = async (patch: Partial<Mine>) => {
    if (!mine) return;
    const prev = mine; setMine({ ...mine, ...patch }); setErr('');
    try { setMine(await request<Mine>('PUT', '/catcher/settings', patch)); toastSaved('Сохранено'); }
    catch (e) { setMine(prev); setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); }
  };
  const saveSpace = async (patch: Partial<Space>) => {
    if (!space) return;
    const prev = space; setSpace({ ...space, ...patch }); setErr('');
    try {
      const { allOff, clientChats, excludedChats, excludedProjects } = { ...space, ...patch };
      setSpace(await request<Space>('PUT', '/catcher/space', { allOff, clientChats, excludedChats, excludedProjects }));
      toastSaved('Сохранено');
    } catch (e) { setSpace(prev); setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); }
  };
  const toggle = (label: string, hint: string, on: boolean, set: (v: boolean) => void, disabled = false) => (
    <label style={{ ...row, alignItems: 'flex-start' }}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => set(e.target.checked)} style={{ marginTop: 3 }} />
      <span><b>{label}</b><br /><span className="dim" style={{ fontSize: 12 }}>{hint}</span></span>
    </label>
  );
  const pick = (list: { id: string; name: string }[], chosen: string[], onAdd: (id: string) => void, placeholder: string) => (
    <select className="input" value="" onChange={(e) => { if (e.target.value) onAdd(e.target.value); }} aria-label={placeholder}>
      <option value="">{placeholder}</option>
      {list.filter((x) => !chosen.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
    </select>
  );

  return (
    <div className="drawer-overlay" {...overlayProps(onClose)}>
      <aside className="drawer drawer-wide ai-help-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3><Icon name="sparkles" size={18} /> ИИ-помощь</h3>
          <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose} title="Закрыть"><Icon name="close" /></button>
        </div>
        {err && <div className="error-text">{err}</div>}

        <div className="drawer-section">
          <div className="drawer-section-title">Мои настройки</div>
          {mine?.spaceOff && <div className="dim">ИИ-функции выключены для всего пространства — включает владелец или руководитель.</div>}
          {mine && (
            <>
              {toggle('Ловец договорённостей в чатах', 'Плашка под сообщением с готовой задачей: исполнитель и срок из фразы', mine.catcherOn, (v) => void saveMine({ catcherOn: v }), mine.spaceOff)}
              {toggle('Договорённости из созвонов', 'Не открыли протокол за сутки — договорённости придут во «Входящие» → «От QEVO»', mine.meetingOn, (v) => void saveMine({ meetingOn: v }), mine.spaceOff)}
              {toggle('Обещания себе', '«Завтра утром сделаю» — предложить стикер на нужное время', mine.selfOn, (v) => void saveMine({ selfOn: v }), mine.spaceOff)}
              <div style={row}>
                <span>Как часто предлагать</span>
                <select className="input" value={mine.frequency} onChange={(e) => void saveMine({ frequency: e.target.value as Mine['frequency'] })}>
                  <option value="rare">Реже — только с исполнителем и сроком</option>
                  <option value="normal">Обычно</option>
                  <option value="often">Чаще</option>
                </select>
              </div>
              <div style={row}>
                <span>Конец рабочего дня</span>
                <TimeField value={mine.workEnd ?? '18:00'} onChange={(v) => void saveMine({ workEnd: v })} ariaLabel="Конец рабочего дня" />
                <span className="dim" style={{ fontSize: 12 }}>«до конца дня», «к пятнице» — до этого времени</span>
              </div>
              <div style={row}>
                <span>Часовой пояс</span>
                <b>{tzHuman(mine.timezone)}</b>
                <button type="button" className="link-btn" onClick={() => navigate({ section: 'profile' })}>изменить в профиле</button>
              </div>
              <div className="dim" style={{ fontSize: 12 }}>Все сроки в ИИ-функциях считаются по поясу из профиля — в плашке, задаче и уведомлениях одинаково.</div>
            </>
          )}
        </div>

        {canManage && space && (
          <div className="drawer-section">
            <div className="drawer-section-title">Пространство</div>
            {toggle('Выключить ИИ-функции для всех', 'Ни одной плашки и карточки «От QEVO» никому в пространстве', space.allOff, (v) => void saveSpace({ allOff: v }))}
            {toggle('Ловец в клиентских чатах', 'Обещания клиента — напоминанием команде. Клиент плашек не видит никогда', space.clientChats, (v) => void saveSpace({ clientChats: v }))}
            <div style={{ marginTop: 8 }}><b>Исключения</b> <span className="dim" style={{ fontSize: 12 }}>— здесь ИИ не читает сообщения</span></div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '4px 0' }}>
              {space.chats.map((c) => (
                <button key={`c${c.id}`} type="button" className="ui-btn ui-btn-outline ui-btn-sm" title="Убрать из исключений"
                  onClick={() => void saveSpace({ excludedChats: space.excludedChats.filter((x) => x !== c.id) })}>Чат: {c.name} ×</button>
              ))}
              {space.projects.map((p) => (
                <button key={`p${p.id}`} type="button" className="ui-btn ui-btn-outline ui-btn-sm" title="Убрать из исключений"
                  onClick={() => void saveSpace({ excludedProjects: space.excludedProjects.filter((x) => x !== p.id) })}>Проект: {p.name} ×</button>
              ))}
              {!space.chats.length && !space.projects.length && <span className="dim">Исключений нет</span>}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {pick(chats, space.excludedChats, (id) => void saveSpace({ excludedChats: [...space.excludedChats, id] }), '+ чат')}
              {pick(projects, space.excludedProjects, (id) => void saveSpace({ excludedProjects: [...space.excludedProjects, id] }), '+ проект')}
            </div>
            <div style={{ marginTop: 10 }}><b>Качество за 30 дней</b> <span className="dim" style={{ fontSize: 12 }}>— по пространству, без разбивки по людям</span></div>
            <table className="ui-table" style={{ fontSize: 13, marginTop: 4 }}>
              <thead><tr><th>Функция</th><th>«Да»</th><th>«Не то»</th><th>Решено</th><th>Ждут</th></tr></thead>
              <tbody>
                {space.quality.map((q) => (
                  <tr key={q.feature}><td>{q.feature}</td><td>{q.share ? `${q.share.yes} %` : '—'}</td><td>{q.share ? `${q.share.no} %` : '—'}</td><td>{q.share?.decided ?? 0}</td><td>{q.open}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </aside>
    </div>
  );
}
