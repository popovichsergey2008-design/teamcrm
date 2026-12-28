import { openAiKeys } from '../lib/ai-keys';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../state/auth';
import { Icon } from './Icon';
import { EmptyState } from './EmptyState';
import { SkeletonList } from './Skeleton';
import { api } from '../lib/api';
import { useEscape } from '../hooks/useEscape';
import { overlayProps } from '../lib/overlay';
import { AiLimitBar } from './AiLimitBar';
import { en, IS_EN, plural } from '../lib/locale';

interface FeatureRow {
  feature: string;
  title: string;
  where: string;
  group: string;
  calls: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  models: string[];
  mockCalls: number;
  lastAt: string | null;
}

interface Usage {
  periodDays: number;
  ownKey?: boolean;
  totalCalls: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  totalCost: number;
  mockCalls: number;
  cacheHitRatio: number;
  byFeature: FeatureRow[];
  byDay: { day: string; calls: number; tokens: number; cost: number; models: string[] }[];
}

const GROUPS: { key: string; title: string }[] = [
  { key: 'tasks', title: 'Задачи и поручения' },
  { key: 'meetings', title: 'Встречи и ежедневные отчёты' },
  { key: 'knowledge', title: 'Знания и поиск' },
  { key: 'service', title: 'Служебное' },
];

/** «3 011 654» читается, «3011654» — нет. */
const num = (n: number) => n.toLocaleString('ru-RU');

/** Доллары с точностью, которая имеет смысл: центы у мелких сумм, целые у крупных. */
/** #5434 п. 5: в RU — рубли (по ориентировочному курсу), за рубежом — доллары */
const RUB_PER_USD = 95;
const money = (usd: number) => {
  if (IS_EN) return usd >= 10 ? `$${usd.toFixed(0)}` : usd >= 0.01 ? `$${usd.toFixed(2)}` : usd > 0 ? '< $0.01' : '$0';
  const rub = usd * RUB_PER_USD;
  return rub >= 10 ? `≈ ${Math.round(rub).toLocaleString('ru-RU')} ₽` : rub >= 0.1 ? `≈ ${rub.toFixed(1).replace('.', ',')} ₽` : rub > 0 ? '< 0,1 ₽' : '0 ₽';
};

const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });

/**
 * Расход ИИ: сколько ушло, на что и когда.
 *
 * Экран отвечает на вопрос, который звучал так: «кажется, ИИ вызывается не везде».
 * Поэтому здесь не только израсходованные токены, но и полный список мест, где вызов
 * заложен, — с нулями напротив тех, что за период не сработали ни разу. Ноль в такой
 * таблице информативнее любого объяснения: сразу видно, что не запускали, а что
 * запускали и вхолостую.
 */
export function AiUsagePanel({ onClose }: { onClose: () => void }) {
  useEscape(onClose);
  const { user } = useAuth();
  // #5494 п. 7: на узком экране график открывается на последних днях
  const chart = useRef<HTMLDivElement>(null);
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.aiUsage(days)
      .then((d) => { if (alive) setData(d as Usage); })
      .catch(() => { if (alive) setData(null); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [days]);

  useEffect(() => { if (chart.current) chart.current.scrollLeft = chart.current.scrollWidth; }, [data, loading]);

  const peak = Math.max(1, ...(data?.byDay ?? []).map((d) => d.tokens));

  return (
    <div className="drawer-overlay" {...overlayProps(onClose)}>
      <aside className="drawer drawer-wide" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3><Icon name="sparkles" size={18} /> Расход ИИ</h3>
          <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onClose} title="Закрыть"><Icon name="close" /></button>
        </div>

        {/* #4779, п. 6.6: вверху — шкала месячного лимита */}
        <AiLimitBar />

        <div className="ai-usage-period">
          {[7, 30, 90].map((d) => (
            <button
              key={d}
              className={`view-btn ${days === d ? 'active' : ''}`}
              onClick={() => setDays(d)}
            >
              {d} дней
            </button>
          ))}
        </div>

        {loading && <SkeletonList rows={5} />}

        {!loading && !data && (
          <EmptyState icon="alert" title="Не удалось получить расход" hint="Попробуйте открыть ещё раз." />
        )}

        {!loading && data && (
          <>
            <div className="ai-usage-sums">
              <div><div className="secretary-big">{num(data.totalTokens)}</div><div className="dim">{plural(data.totalTokens, 'токен', 'токена', 'токенов')} за период</div></div>
              <div><div className="secretary-big">{money(data.totalCost)}</div><div className="dim">примерная стоимость</div></div>
              <div><div className="secretary-big">{num(data.totalCalls)}</div><div className="dim">{plural(data.totalCalls, 'обращение', 'обращения', 'обращений')} к ИИ</div></div>
            </div>

            <div className="dim ai-usage-note">
              {en('Токенов на вход', 'Input')} {num(data.inputTokens)} · {en('на выход', 'output')} {num(data.outputTokens)}
              {data.cacheHitRatio > 0 && ` · из кэша ${Math.round(data.cacheHitRatio * 100)}%`}
            </div>

            {/* Работа на заглушке — главное объяснение ощущения «ИИ не работает»:
                конвейер отрабатывает, но думает не модель. */}
            {data.mockCalls > 0 && (
              <div className="error-text ai-usage-mock">
                <Icon name="alert" size={13} /> <span>ИИ не ответил на {num(data.mockCalls)} {plural(data.mockCalls, 'обращение', 'обращения', 'обращений')}:
                вместо него сработали простые правила, ответы могли быть хуже обычных. {user?.role === 'owner' ? <>Проверьте ключи: <button type="button" className="link-btn" onClick={openAiKeys}>Настройки → Интеграции</button></> : 'Проверить ключи может владелец компании'}.</span>
              </div>
            )}

            <div className="drawer-section-title" style={{ marginTop: 14 }}>По дням</div>
            {data.byDay.length === 0 ? (
              <div className="dim">За этот период ИИ не вызывался ни разу.</div>
            ) : (
              <div className="ai-usage-days" ref={chart}>
                {data.byDay.map((d) => (
                  <div key={d.day} className="ai-usage-day" title={`${dayLabel(d.day)}: ${num(d.tokens)} ${plural(d.tokens, 'токен', 'токена', 'токенов')}, ${d.calls} ${plural(d.calls, 'обращение', 'обращения', 'обращений')}`}>
                    <span className="ai-usage-bar" style={{ height: `${Math.max(3, (d.tokens / peak) * 100)}%` }} />
                    <span className="ai-usage-daylabel">{dayLabel(d.day)}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="drawer-section-title" style={{ marginTop: 14 }}>Куда уходит</div>
            <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>
              Пустая строка означает, что за период эта возможность не запускалась ни разу.
              {!data.ownKey && ' То, что QEVO делает сам (фоновый помощник, утренний бриф, поиск по базе знаний), в лимит не идёт и здесь не показано.'}
            </div>

            {GROUPS.map((g) => {
              const rows = data.byFeature.filter((f) => f.group === g.key);
              if (!rows.length) return null;
              return (
                <div key={g.key} className="ai-usage-group">
                  <div className="ai-usage-group-head">{g.title}</div>
                  {rows.map((f) => (
                    <div key={f.feature} className={`ai-usage-row${f.calls === 0 ? ' idle' : ''}`}>
                      <div className="ai-usage-what">
                        <div className="ai-usage-title">{f.title}</div>
                        <div className="dim ai-usage-where">
                          {f.where}
                          {/* #5434 п. 5: модели — для тех, кому интересно, на телефоне не показываем */}
                          {f.models.length > 0 && <span className="ai-usage-models">{` · ${f.models.join(', ')}`}</span>}
                        </div>
                      </div>
                      <div className="ai-usage-nums">
                        {f.calls === 0 ? (
                          <span className="dim">не запускалось</span>
                        ) : (
                          <>
                            <span className="ai-usage-tokens">{num(f.tokens)} {IS_EN ? 'tokens' : plural(f.tokens, 'токен', 'токена', 'токенов')}</span>
                            <span className="dim">{IS_EN ? `${f.calls} ${f.calls === 1 ? 'time' : 'times'}` : `${f.calls} ${plural(f.calls, 'раз', 'раза', 'раз')}`} · {money(f.cost)}</span>
                            {f.mockCalls > 0 && <span className="ui-badge ui-badge-warn" title="На часть обращений ИИ не ответил — сработали простые правила">ИИ отвечал не всегда</span>}
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </>
        )}
      </aside>
    </div>
  );
}
