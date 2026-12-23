import { useEffect, useState } from 'react';
import { api, ApiError, type LoopsPrefs as Prefs } from '../lib/api';

const LOOP_RU: Record<string, string> = {
  обещание: 'обещание', решение_без_задачи: 'решение без задачи', срок_событие: 'срок или событие', вопрос_без_ответа: 'вопрос без ответа',
  блокер: 'препятствие', сдано_ждёт_приёмки: 'сдано, ждёт приёмки', повтор: 'повтор', противоречие: 'противоречие', поиск: 'поиск', 'непонятно_в_QEVO': 'непонятно в QEVO',
};

/**
 * #5176 п. 22: фоновый помощник в профиле — включён ли, сколько сообщений в день, когда
 * утренняя сводка, что отключено («Больше не предлагать») с кнопкой «Вернуть».
 * Тихие часы — общие с уведомлениями, они выше в этой же вкладке.
 */
export function LoopsPrefs() {
  const [p, setP] = useState<Prefs | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.loopsPrefs().then(setP).catch(() => setP(null)); }, []);
  if (!p) return null;

  const save = async (patch: Partial<Pick<Prefs, 'enabled' | 'dailyLimit' | 'digestEnabled' | 'digestTime'>>) => {
    setErr('');
    const was = p;
    setP({ ...p, ...patch });
    try { setP(await api.loopsSavePrefs(patch)); }
    catch (e) { setP(was); setErr(e instanceof ApiError ? e.message : 'Не сохранилось — попробуйте ещё раз'); }
  };
  const unmute = async (topic: string) => {
    try { setP(await api.loopsUnmute(topic)); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось'); }
  };

  return (
    <div className="drawer-section">
      <div className="drawer-section-title">Фоновый помощник</div>
      <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>
        QEVO-бот замечает обещания без задачи, вопросы без ответа и сроки в переписке и пишет вам
        в чат с ботом: одно сообщение и одно напоминание, не больше лимита в день. Остальное —
        утренней сводкой. В тихие часы и выходные — только то, что останавливает работу.
        {!p.active && ' Сейчас в вашем пространстве помощник выключен.'}
      </div>
      <label className="notify-row">
        <input type="checkbox" checked={p.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />
        Присылать подсказки помощника
      </label>
      <label className="notify-row">
        <span style={{ flex: 1 }}>Не больше сообщений в день</span>
        <input type="number" min={1} max={20} value={p.dailyLimit} style={{ width: 64 }}
          onChange={(e) => void save({ dailyLimit: Math.max(1, Math.min(20, Number(e.target.value) || 5)) })} />
      </label>
      <label className="notify-row">
        <input type="checkbox" checked={p.digestEnabled} onChange={(e) => void save({ digestEnabled: e.target.checked })} />
        Утренняя сводка «За вами N шагов»
      </label>
      <label className="notify-row">
        <span style={{ flex: 1 }}>Время сводки (пусто — начало рабочего дня)</span>
        <input type="time" value={p.digestTime ?? ''} onChange={(e) => void save({ digestTime: e.target.value || null })} />
      </label>
      {p.muted.length > 0 && (
        <>
          <div className="dim" style={{ fontSize: 12, marginTop: 8 }}>Отключённые темы</div>
          {p.muted.map((m) => (
            <div key={m.topic} className="notify-row" style={{ justifyContent: 'space-between' }}>
              <span>{m.topic.replace(/-/g, ' ')}{m.loop ? <span className="dim"> · {LOOP_RU[m.loop] ?? m.loop}</span> : null}</span>
              <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => void unmute(m.topic)}>Вернуть</button>
            </div>
          ))}
        </>
      )}
      {err && <div className="form-error" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  );
}
