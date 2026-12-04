import type { BotTrace } from '../../lib/api';

const TOOL_WORDS: Record<string, string> = {
  how_to: 'справочник', search_tasks: 'поиск задач', get_task: 'карточка задачи', get_project: 'проект',
  search_messages: 'поиск в переписке', chat_recent: 'последние сообщения', global_search: 'общий поиск',
  search_knowledge: 'знания компании', hub_files: 'файлы Инфоцентра', my_day: 'мой день', my_day_card: 'карточка дня',
  my_events: 'мои встречи', find_slots: 'свободные окна', team_status: 'кто свободен', team_pulse: 'пульс команды',
  web_search: 'интернет', read_url: 'страница из интернета', unanswered: 'без ответа', whats_missed: 'что пропущено',
  waiting_for_me: 'что ждёт меня', mail_inbox: 'почта', calendar_agent: 'календарь',
  'переход': 'переход по разделу', ui: 'действие в приложении', space: 'смена пространства', status: 'статус',
};
const PROMPT_WORDS: Record<string, string> = {
  'anthill.identity': 'Кто такой бот', 'anthill.answer_rules': 'Правила ответа', 'anthill.plan': 'Планировщик',
  'anthill.deep': 'Глубокий разбор', 'anthill.next_wave': 'Глубокий разбор: чего не хватает', 'anthill.memory': 'Память',
  'anthill.attachment_image': 'Картинка во вложении',
};
const sec = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} с` : `${ms} мс`);
const paramsText = (p: Record<string, unknown>) => Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '')
  .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join(' · ');

/**
 * #5127: «Как бот думал» — под ответом, по требованию. Это и есть окно для обучения бота:
 * видно, какие промпты (и какие версии) участвовали, что решил планировщик, какие инструменты
 * звались и с чем, что они нашли и сколько это заняло. Промпты правятся в «Настройки бота → Промпты».
 */
export function BotTraceView({ trace, onOpenPrompts }: { trace: BotTrace; onOpenPrompts?: () => void }) {
  return (
    <div className="bv-trace" role="region" aria-label="Как бот думал">
      <div className="bv-trace-row">
        <b>{trace.path === 'rules' ? 'Без нейросети' : 'С нейросетью'}</b>
        <span className="dim"> · {sec(trace.ms)}{trace.fast ? ` · команда: ${TOOL_WORDS[trace.fast] ?? trace.fast}` : ''}{trace.skill ? ` · навык «${trace.skill}»` : ''}</span>
      </div>
      {trace.plan && (
        <div className="bv-trace-row">
          <span className="bv-trace-k">План{trace.plan.byRules ? ' (правилами)' : ''}:</span>
          {!trace.plan.calls.length && !trace.plan.actions.length
            ? <span className="dim"> данных не искать — ответить так</span>
            : (
              <>
                {trace.plan.calls.map((c, i) => <span key={`c${i}`} className="bv-trace-chip">{TOOL_WORDS[c.tool] ?? c.tool}</span>)}
                {trace.plan.actions.map((a, i) => <span key={`a${i}`} className="bv-trace-chip is-act">действие: {a.tool}</span>)}
              </>
            )}
        </div>
      )}
      {trace.tools.length > 0 && (
        <ul className="bv-trace-tools">
          {trace.tools.map((t, i) => (
            <li key={i} className={t.error ? 'is-err' : undefined}>
              <b>{TOOL_WORDS[t.tool] ?? t.tool}</b>
              {paramsText(t.params) && <span className="dim"> — {paramsText(t.params)}</span>}
              <span className="dim"> · {t.error ? 'ошибка' : t.chars ? `нашёл ${t.sources ? `${t.sources} ист., ` : ''}${t.chars} зн.` : 'пусто'} · {sec(t.ms)}</span>
            </li>
          ))}
        </ul>
      )}
      {trace.prompts.length > 0 && (
        <div className="bv-trace-row">
          <span className="bv-trace-k">Промпты:</span>
          {trace.prompts.map((p, i) => (
            <button key={i} type="button" className="bv-trace-chip is-link" onClick={onOpenPrompts} title={p.key}>
              {PROMPT_WORDS[p.key] ?? p.key}{p.version ? ` v${p.version}` : ''}
            </button>
          ))}
          {trace.answer && <span className="dim"> · ответ {sec(trace.answer.ms)}, {trace.answer.chars} зн.</span>}
        </div>
      )}
    </div>
  );
}
