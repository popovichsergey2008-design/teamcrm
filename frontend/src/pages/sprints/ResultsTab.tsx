import { useEffect, useState } from 'react';
import { ApiError } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { Term } from './SprintHelp';
import { plural, Results, SprintDetail, sprintsApi } from './sprints-api';

/**
 * «Итоги» (п. 7; Scrum — п. 12.4): итог последнего спринта, средний темп (velocity) за
 * 5 спринтов, в срок, ожидание проверки, столбцы «сделано / запланировано» и совет по
 * объёму. «Скачать PDF» и «Отправить в чат команды».
 */
export function ResultsTab({ d, onChanged }: { d: SprintDetail; onChanged: () => void }) {
  const scrum = d.space.scrum && d.space.estimateMode !== 'none';
  const [unit, setUnit] = useState<'tasks' | 'points'>(scrum ? 'points' : 'tasks');
  const [r, setR] = useState<Results | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [notes, setNotes] = useState(d.sprint.reviewNotes ?? '');
  useEffect(() => { void sprintsApi.results(d.space.id, unit).then(setR).catch((e) => setErr(e instanceof ApiError ? e.message : 'Не загрузилось')); }, [d.space.id, unit, d.sprint.status]);
  const pdf = async () => {
    setBusy('pdf');
    try {
      const blob = await sprintsApi.pdf(d.sprint.id);
      const url = URL.createObjectURL(blob); const a = document.createElement('a');
      a.href = url; a.download = `Итоги спринтов — ${d.space.title}.pdf`; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'PDF не собрался'); } finally { setBusy(''); }
  };
  const chat = async () => {
    setBusy('chat');
    try { await sprintsApi.sendChat(d.sprint.id); toastSaved('Отправлено в чат команды', d.space.title); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не отправилось'); } finally { setBusy(''); }
  };
  const saveNotes = async () => { await sprintsApi.update(d.sprint.id, { reviewNotes: notes }).catch(() => undefined); toastSaved('Заметки обзора сохранены'); onChanged(); };
  const pts = unit === 'points';
  const max = Math.max(1, ...(r?.bars ?? []).map((b) => Math.max(b.done, b.planned)));
  // 01.12 (п. 4): «среднее за 5 спринтов» при одном завершённом — врали; теперь по реальному числу
  const n = r?.sprints ?? r?.bars.length ?? 0;
  const over = n ? `за ${n} ${plural(n, 'спринт', 'спринта', 'спринтов')}` : 'по завершённым спринтам';
  const imp = r?.last?.impediments ?? 0;
  const impDone = r?.last?.impedimentsResolved ?? 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="spr-head">
        <h2 style={{ margin: 0, fontSize: 17 }}>Итоги спринтов{d.space.scrum ? ' · Scrum' : ''}</h2>
        <div className="spr-head-right">
          {scrum && (
            <span className="spr-seg" role="group" aria-label="Очки или задачи">
              <button type="button" aria-pressed={pts} onClick={() => setUnit('points')}>очки</button>
              <button type="button" aria-pressed={!pts} onClick={() => setUnit('tasks')}>задачи</button>
            </span>
          )}
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md" disabled={!!busy} onClick={() => void pdf()}>{busy === 'pdf' ? 'Собираю…' : 'Скачать PDF'}</button>
          <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={!!busy || d.space.kind === 'team'} title={d.space.kind === 'team' ? 'У команды нет общего чата — скачайте PDF' : undefined} onClick={() => void chat()}>Отправить в чат команды</button>
        </div>
      </div>
      {err && <div className="error-text">{err}</div>}
      {!r ? <div className="spr-card dim">Считаю…</div> : (<>
        <div className="spr-grid4">
          <div className="spr-kpi"><b>{r.last ? (pts ? `${r.last.done} из ${r.last.total}` : `${r.last.done} из ${r.last.total}`) : '—'}</b>
            {/* #5433 п. 3: «сделано 0 из 19 очков в спринте 51» */}
            <span>{r.last ? (pts ? `${plural(r.last.total, 'очко', 'очка', 'очков')} сделано в «${r.last.name}»` : `${r.last.name} · ${r.last.total ? Math.round((r.last.done / r.last.total) * 100) : 0}%`) : 'завершённых спринтов пока нет'}</span></div>
          <div className="spr-kpi"><b>{r.avg != null ? String(r.avg).replace('.', ',') : '—'}</b><span>{pts ? `скорость команды, среднее ${over}` : `средний темп ${over}`}</span></div>
          {pts
            ? <div className="spr-kpi"><b>{r.goals.total ? `${r.goals.reached} из ${r.goals.total}` : '—'}</b><span>{r.goals.total ? 'целей спринта достигнуто' : 'в завершённых спринтах целей не было'}</span></div>
            : <div className="spr-kpi"><b>{r.onTime ? `${r.onTime.ok} из ${r.onTime.all}` : '—'}</b><span>в срок</span></div>}
          {pts
            ? <div className="spr-kpi"><b>{imp ? `${impDone} из ${imp}` : '—'}</b><span>{imp ? `${plural(imp, 'препятствие', 'препятствия', 'препятствий')} со стендапов снято` : 'препятствий со стендапов не было'}</span></div>
            : <div className="spr-kpi"><b>{r.avgWaitDays != null ? `${String(r.avgWaitDays).replace('.', ',')} дня` : '—'}</b><span>среднее ожидание проверки</span></div>}
        </div>
        <section className="spr-card">
          <div className="spr-card-h"><span>{pts ? <Term k="velocity">Скорость команды: сделано / запланировано, очки</Term> : 'Сделано / запланировано по спринтам'}</span></div>
          {r.bars.length ? (
            <div className="spr-bars">
              {r.bars.map((b, i) => (
                <div key={b.id}>
                  <i className={i === r.bars.length - 1 ? 'last' : ''} style={{ height: `${Math.round((b.done / max) * 170)}px` }} title={`${b.name}: ${b.done} из ${b.planned}`} />
                  <small>{b.number}</small><b>{b.done}/{b.planned}</b>
                </div>
              ))}
            </div>
          ) : <div className="spr-empty">Столбцы появятся после первого завершённого спринта.</div>}
          {r.advice && <p className="dim" style={{ margin: '10px 0 0' }}>{/^Совет/.test(r.advice) ? r.advice : `Совет QEVO. ${r.advice[0].toUpperCase()}${r.advice.slice(1)}`}{pts ? ' Переключатель «очки / задачи» меняет все цифры и график сгорания.' : ''}</p>}
        </section>
        {(r.byProject ?? []).length > 0 && (
          <section className="spr-card">
            <div className="spr-card-h"><span>По проектам · {r.last?.name}</span></div>
            {(r.byProject ?? []).map((p) => <div key={p.name} className="spr-standup-row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto' }}><b>{p.name}</b><span>сделано {p.done} из {p.total}</span></div>)}
          </section>
        )}
        {r.last?.retro && (
          <section className="spr-card">
            <div className="spr-card-h"><span>Выводы {r.last.name}</span></div>
            <div><b>Что помогло:</b> {r.last.retro.helped || '—'}</div>
            <div><b>Что мешало:</b> {r.last.retro.hindered || '—'}</div>
            <div><b>Что меняем:</b> {r.last.retro.change || '—'}</div>
            {/* 01.12 (п. 9, ТЗ 12.4): сколько препятствий снято — строкой в итогах Scrum */}
            {d.space.scrum && imp > 0 && <div><b>Препятствий снято:</b> {impDone} из {imp}</div>}
          </section>
        )}
        {d.space.scrum && (
          <section className="spr-card">
            <div className="spr-card-h"><span>Заметки обзора · {d.sprint.name}</span><span className="dim">что показали, что приняли, что добавили в бэклог</span></div>
            <textarea className="input" style={{ width: '100%', minHeight: 90 }} value={notes} onChange={(e) => setNotes(e.target.value)}
              placeholder="Показали заказчику: …  Принято: …  В бэклог добавлено: …" />
            <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" style={{ marginTop: 8 }} onClick={() => void saveNotes()}>Сохранить заметки</button>
          </section>
        )}
      </>)}
    </div>
  );
}
