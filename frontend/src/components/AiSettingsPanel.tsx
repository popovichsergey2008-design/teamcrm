import { useEffect, useState } from 'react';
import { IS_EN } from '../lib/locale';
import { api, ApiError } from '../lib/api';
import { OptionSelect } from './ui/option-select';

/** Подписи моделей Kimi в выборе: чем они отличаются для работы CRM. */
const KIMI_HINT: Record<string, string> = {
  'kimi-k3.2-flash': 'рекомендуем: быстрая и недорогая',
  'kimi-k3.1-pro': 'самая сильная, медленнее и дороже',
  'kimi-k3': 'прежняя сильная модель, дороже',
  // Yandex AI Studio (16.11): из России напрямую, ~1 с на ответ
  'yandex:yandexgpt/latest': 'ЯндексGPT Pro — Яндекс, из России напрямую',
  'yandex:yandexgpt-5.1/latest': 'ЯндексGPT Pro 5.1 — Яндекс',
  'yandex:yandexgpt-lite/latest': 'ЯндексGPT Lite — Яндекс, быстрая и дешёвая',
  'yandex:aliceai-llm/latest': 'Алиса AI — Яндекс',
  'yandex:aliceai-llm-flash/latest': 'Алиса AI Flash — Яндекс, быстрая',
  'yandex:deepseek-v4-flash/latest': 'DeepSeek через Яндекс',
  'yandex:deepseek-v4.1-flash/latest': 'DeepSeek 4.1 через Яндекс',
  'yandex:qwen3.6-35b-a3b/latest': 'Qwen через Яндекс',
};

/** BYOK: ключи ИИ-провайдеров (шифруются на сервере) + выбор модели чата. Встраивается в «Интеграции». */
export function AiSettingsSection() {
  const [s, setS] = useState<any>(null);
  const [openaiKey, setOpenaiKey] = useState('');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [kimiKey, setKimiKey] = useState('');
  const [yandexKey, setYandexKey] = useState('');
  const [brainModel, setBrainModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  /** Результат пробного вызова: отвечает ли выбранная модель и кто ответил на самом деле. */
  const [check, setCheck] = useState<{ ok: boolean; answered: string | null; fallback: boolean; error: string | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const flash = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 3500); };

  const load = () => api.aiSettingsGet().then((r) => { setS(r); setBrainModel(r.brainModel ?? ''); }).catch(() => undefined);
  const loadModels = () => api.aiSettingsModels().then((list) => setModels(IS_EN ? list.filter((m) => !m.startsWith('yandex:')) : list)).catch(() => undefined);
  useEffect(() => { load(); loadModels(); }, []);

  const save = async (patch: { openaiKey?: string; anthropicKey?: string; openrouterKey?: string; kimiKey?: string; yandexKey?: string; brainModel?: string }) => {
    try { const r = await api.aiSettingsSave(patch); setS(r); setBrainModel(r.brainModel ?? ''); flash('Сохранено'); loadModels(); return r; }
    catch (e) { flash(e instanceof ApiError ? e.message : 'Ошибка'); }
  };

  const saveKeys = async () => {
    const patch: any = {};
    if (openaiKey.trim()) patch.openaiKey = openaiKey.trim();
    if (anthropicKey.trim()) patch.anthropicKey = anthropicKey.trim();
    if (openrouterKey.trim()) patch.openrouterKey = openrouterKey.trim();
    if (kimiKey.trim()) patch.kimiKey = kimiKey.trim();
    if (yandexKey.trim()) patch.yandexKey = yandexKey.trim();
    if (!Object.keys(patch).length) return flash('Вставьте ключ');
    const r = await save(patch);
    if (r) { setOpenaiKey(''); setAnthropicKey(''); setOpenrouterKey(''); setKimiKey(''); setYandexKey(''); }
  };

  if (!s) return null;
  return (
    <>
        {/* #4779, п. 6.5: лимит месяца кончился — что делать */}
        {s.trial?.serverKey && s.trial.reason === 'exhausted' && (
          <div className="error-text" style={{ fontSize: 13, margin: '6px 0' }} role="alert">
            Лимит ИИ закончился. Подключите ключ Kimi, для команды из 15 человек это примерно $2-5 в месяц.
          </div>
        )}
        {/* #4779, п. 6.1: какой ключ подключить */}
        <div style={{ fontSize: 13, margin: '6px 0' }}>
          Рекомендуем Kimi (модель kimi-k3.2-flash) для текста и OpenAI для речи. В тариф входит 1 000 000 токенов в месяц на пространство, этого хватает на 3-6 человек. Команда из 15 человек платит Kimi примерно $2-5 в месяц.
        </div>
        {s.trial?.serverKey && s.trial.reason === 'trial' && (
          <div className="pnl-good" style={{ fontSize: 12, margin: '6px 0' }}>
            {IS_EN ? <>Without your own key: {Math.round(s.trial.tokensUsed / 1000) * 1000 >= 1000 ? (Math.round(s.trial.tokensUsed / 1000) * 1000).toLocaleString('en-US') : s.trial.tokensUsed} of 1,000,000 tokens used this month, resets {s.trial.endsAt ? new Date(s.trial.endsAt).toLocaleDateString('en-US', { day: 'numeric', month: 'long' }) : 'on the 1st'}.</> : <>Без своего ключа: использовано {Math.round(s.trial.tokensUsed / 1000).toLocaleString('ru-RU')} тыс. из 1 000 тыс. токенов этого месяца, лимит обновится {s.trial.endsAt ? new Date(s.trial.endsAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : '1-го числа'}.</>}
          </div>
        )}
        <div className="dim" style={{ fontSize: 12 }}>Ваш ключ шифруется на сервере и используется вместо общего — без лимита QEVO.</div>
        {msg && <div className="dim">{msg}</div>}

        {/* Kimi — основной ИИ (19.10): с его ключом вся текстовая работа ИИ идёт через Kimi */}
        <div className="drawer-section-title">Ключ Kimi (Moonshot AI) — основной ИИ <span className="ui-badge ui-badge-neutral">Рекомендуем</span></div>
        {/* #4779, п. 6.2 */}
        <div style={{ fontSize: 12, marginBottom: 4 }}>
          Рекомендуем. Зарегистрируйтесь на <a href="https://platform.kimi.ai" target="_blank" rel="noreferrer">сайте Kimi</a>, пополните баланс от $1, создайте ключ.
        </div>
        <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>
          Статус: {s.kimiKeySet ? 'задан (свой)' : s.globalKimi && s.trial?.allowed !== false ? 'используется общий' : '— не задан —'}.
          {' '}С ключом Kimi через него идёт вся текстовая работа ИИ: QEVO-бот, разбор встреч и чатов, черновики задач,
          сводки, ИИ-агент. Расшифровки речи, озвучки и поиска по базе знаний у Kimi нет — для них остаётся ключ OpenAI.
          Ключ — на <span className="dim">platform.kimi.ai</span>.
        </div>
        <input className="input add-user-input" type="password" placeholder="sk-... (ключ Kimi)" value={kimiKey} onChange={(e) => setKimiKey(e.target.value)} />

        {/* 16.11: Яндекс — модели на выбор и запасной путь, когда OpenAI или Kimi недоступны из России */}
        {!IS_EN && <>{/* #5517 п. 1: в английской версии Яндекса нет */}
        <div className="drawer-section-title">Ключ Yandex AI Studio — ЯндексGPT и запасной ИИ</div>
        <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>
          Статус: {s.yandexKeySet ? `задан (каталог ${s.yandexFolder ?? '—'})` : '— не задан —'}.
          {' '}С ключом в выборе модели появляются ЯндексGPT, Алиса AI и DeepSeek через Яндекс, а если основной ИИ не
          ответил (например, OpenAI или Kimi недоступны из России) — ответит ЯндексGPT. Ключ API сервисного аккаунта
          с ролью ai.languageModels.user — в <a href="https://aistudio.yandex.ru" target="_blank" rel="noreferrer">AI Studio</a>.
        </div>
        <input className="input add-user-input" type="password" placeholder="AQVN... (ключ API Yandex Cloud)" value={yandexKey} onChange={(e) => setYandexKey(e.target.value)} />
        </>}

        <div className="drawer-section-title">Ключ OpenAI (GPT) — речь, голос, поиск</div>
        {/* #4779, п. 6.3 */}
        <div style={{ fontSize: 12, marginBottom: 4 }}>Нужен для созвонов и голосовых.</div>
        <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>
          Статус: {s.openaiKeySet ? 'задан (свой)' : s.globalOpenai ? 'используется общий' : '— не задан —'}
        </div>
        <input className="input add-user-input" type="password" placeholder="sk-... (вставьте, чтобы задать/сменить)" value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} />

        <div className="drawer-section-title">Ключ Anthropic (Claude) — опционально</div>
        <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>Статус: {s.anthropicKeySet ? 'задан' : '— не задан —'}</div>
        <input className="input add-user-input" type="password" placeholder="sk-ant-..." value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} />

        <div className="drawer-section-title">Ключ OpenRouter — опционально (бесплатные модели)</div>
        <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>
          Статус: {s.openrouterKeySet ? 'задан' : s.globalOpenrouter ? 'используется общий' : '— не задан —'}. Один ключ OpenRouter <b>полностью заменяет OpenAI</b> — покрывает и ответы ИИ (в т.ч. бесплатные модели Llama/DeepSeek/Gemini Flash), и семантический поиск/индексацию (эмбеддинги через OpenRouter). Ключ — на <span className="dim">openrouter.ai/keys</span>.
        </div>
        <input className="input add-user-input" type="password" placeholder="sk-or-..." value={openrouterKey} onChange={(e) => setOpenrouterKey(e.target.value)} />

        <button className="ui-btn ui-btn-primary ui-btn-sm" style={{ width: '100%', marginTop: 6 }} onClick={saveKeys}>Сохранить ключи</button>
        {(s.openaiKeySet || s.anthropicKeySet || s.openrouterKeySet || s.kimiKeySet || s.yandexKeySet) && (
          <button className="ui-btn ui-btn-ghost ui-btn-sm" style={{ width: '100%', marginTop: 6 }} onClick={() => save({ openaiKey: '', anthropicKey: '', openrouterKey: '', kimiKey: '', yandexKey: '' })}>Удалить свои ключи (вернуться к общему)</button>
        )}

        <div className="drawer-section-title">Модель ответов ИИ (Brain)</div>
        {/* #5696: выбранную модель отключает сам Kimi — ИИ уже на новой, человек должен понимать почему */}
        {s.retiredModel && (
          <div style={{ fontSize: 13, margin: '6px 0' }} role="status"><b>{s.retiredModel}</b> больше не используется: Kimi её отключает. ИИ уже работает на kimi-k3.2-flash. Ваш ключ подходит, менять ничего не нужно.</div>
        )}
        <div className="team-rate">
          <OptionSelect className="input" value={brainModel} onChange={(e) => setBrainModel(e.target.value)}>
            <option value="">по умолчанию (kimi-k3.2-flash)</option>
            {models.map((m) => <option key={m} value={m}>{m}{m.endsWith(':free') ? ' — бесплатно' : ''}{KIMI_HINT[m] ? ` — ${KIMI_HINT[m]}` : ''}</option>)}
          </OptionSelect>
          <button className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => save({ brainModel })}>Применить</button>
        </div>

        {/* «Есть в списке» и «отвечает» — разные вещи: часть моделей живёт в другом API
            или недоступна аккаунту. Раньше это выяснялось молча — запрос падал,
            включался запасной вариант, и человек считал, что работает выбранная. */}
        <button
          className="ui-btn ui-btn-ghost ui-btn-sm"
          style={{ marginTop: 6 }}
          disabled={checking}
          onClick={async () => {
            setChecking(true); setCheck(null);
            try { setCheck(await api.aiCheckModel()); }
            catch (e) { flash(e instanceof ApiError ? e.message : 'Не удалось проверить'); }
            finally { setChecking(false); }
          }}
        >
          {checking ? 'Проверяю…' : 'Проверить модель'}
        </button>

        {check && (
          <div className={check.ok && !check.fallback ? 'pnl-good' : 'error-text'} style={{ fontSize: 12, marginTop: 6 }}>
            {check.ok && !check.fallback && `Модель ${check.answered} отвечает.`}
            {check.ok && check.fallback && (
              `Выбранная модель не ответила — вместо неё сработала ${check.answered}. `
              + 'Проверьте название и доступ к ней в вашем аккаунте.'
            )}
            {!check.ok && (check.error ?? 'Модель не ответила.')}
          </div>
        )}
        <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
          Модели по вашим ключам (обновляется после сохранения ключа). Модели с «:free» — бесплатные через OpenRouter.
          Это модель для ответов/чата; эмбеддинги поиска идут через OpenAI-совместимую модель (по вашему ключу OpenAI или OpenRouter).
        </div>
    </>
  );
}
