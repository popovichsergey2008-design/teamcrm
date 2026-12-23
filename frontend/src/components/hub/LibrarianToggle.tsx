import { useEffect, useState } from 'react';
import { hourLabel } from '../../lib/locale';
import { ApiError, request } from '../../lib/api';

/**
 * Выключатель ИИ-библиотекаря в настройках проекта (#4659).
 *
 * Отдельным ленивым куском: окно настроек грузится с первым экраном, а там бюджет
 * веса исчерпан. Модуль Инфоцентра (hub-api, колонку) не тянет — только один запрос.
 */
export function LibrarianToggle({ projectId, initial, onDone }: {
  projectId: string;
  initial: boolean;
  onDone: (msg: string, error?: boolean) => void;
}) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const toggle = async (next: boolean) => {
    setBusy(true);
    setOn(next);
    try {
      await request('PATCH', `/projects/${projectId}/hub/passport`, { hubLibrarian: next });
      onDone(next ? 'Библиотекарь будет собирать Инфоцентр каждое утро' : 'Библиотекарь выключен — Инфоцентр пополняется только вручную');
    } catch (e) {
      setOn(!next);
      onDone(e instanceof ApiError ? e.message : 'Не удалось изменить', true);
    } finally { setBusy(false); }
  };
  // #5339: время утреннего обхода и кому слать сводку — у проекта свои
  const [hour, setHour] = useState<number | null>(null);
  const [to, setTo] = useState<string>('');
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    void request<{ project: { hubLibrarianHour?: number; hubSummaryTo?: string | null }; team?: { members?: { userId: string; name?: string }[] } }>('GET', `/projects/${projectId}/hub`)
      .then((r) => {
        setHour(r.project.hubLibrarianHour ?? 6); setTo(r.project.hubSummaryTo ?? '');
        setPeople((r.team?.members ?? []).map((m) => ({ id: String(m.userId), name: m.name ?? '' })).filter((m) => m.name));
      }).catch(() => setHour(6));
  }, [projectId]);
  // #5110: час вечернего «Что я выучил» — один на всё пространство, меняет владелец
  const [evening, setEvening] = useState<number | null>(null);
  useEffect(() => {
    void request<{ hour: number; canEdit: boolean }>('GET', '/hub-learning/settings').then((r) => { if (r.canEdit) setEvening(r.hour); }).catch(() => undefined);
  }, []);
  const saveEvening = async (h: number) => {
    const was = evening;
    setEvening(h);
    try { await request('PATCH', '/hub-learning/settings', { hour: h }); onDone(`Бот изучает новые файлы каждый вечер в ${hourLabel(h)}`); }
    catch (e) { setEvening(was); onDone(e instanceof ApiError ? e.message : 'Не удалось сохранить', true); }
  };
  const saveMore = async (patch: { hubLibrarianHour?: number; hubSummaryTo?: string | null }) => {
    try {
      await request('PATCH', `/projects/${projectId}/hub/passport`, patch);
      onDone(patch.hubLibrarianHour !== undefined ? `Обход — каждое утро в ${patch.hubLibrarianHour}:00` : 'Получатель утренней сводки сохранён');
    } catch (e) { onDone(e instanceof ApiError ? e.message : 'Не удалось сохранить', true); }
  };
  return (
    <div className="drawer-section">
      <div className="drawer-section-title">Инфоцентр</div>
      <label className="notify-row">
        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
        ИИ-библиотекарь — каждое утро собирает ссылки, файлы и решения в Инфоцентр
      </label>
      <p className="dim">Каждое утро по времени компании разбирает созвоны, чаты, задачи и вложения за сутки, кладёт новое в базу знаний с пометкой «изучен ботом» и присылает сводку. Добавленное помечено «ИИ» и снимается одним нажатием.</p>
      {on && hour !== null && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Обход в
            <select className="input" value={hour} disabled={busy} onChange={(e) => { const h = Number(e.target.value); setHour(h); void saveMore({ hubLibrarianHour: h }); }} aria-label="Час утреннего обхода">
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
          </label>
          <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Сводку слать
            <select className="input" value={to} disabled={busy} onChange={(e) => { setTo(e.target.value); void saveMore({ hubSummaryTo: e.target.value || null }); }} aria-label="Кому слать утреннюю сводку">
              <option value="">ответственному за проект</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {evening !== null && (
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>«Что я выучил» во всех проектах в
              <select className="input" value={evening} onChange={(e) => void saveEvening(Number(e.target.value))} aria-label="Час вечернего изучения файлов">
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
    </div>
  );
}
