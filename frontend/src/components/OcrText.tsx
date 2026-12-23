import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { ApiError, request } from '../lib/api';
import './ocr-text.css';

interface State { status: 'none' | 'running' | 'done' | 'failed'; text: string | null; reason: string | null; canRecognize: boolean }

/**
 * «Распознать текст» у картинки и скана (#5110) — в Инфоцентре, задаче и чате. Распознаётся один раз:
 * потом текст видят все, у кого есть файл, и по нему отвечает бот.
 */
export default function OcrText({ fileId, className }: { fileId: string; className?: string }) {
  const [s, setS] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const running = s?.status === 'running';

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { void request<State>('GET', `/file-text/${fileId}`).then(setS).catch(() => undefined); }, 3000);
    return () => clearInterval(t);
  }, [running, fileId]);

  // готовый текст сервер отдаёт сразу, второй раз не распознаёт
  const start = async () => {
    setBusy(true); setErr(''); setOpen(true);
    try { setS(await request<State>('POST', `/file-text/${fileId}`, {})); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось — проверьте связь'); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(s?.text ?? ''); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setErr('Не удалось скопировать'); }
  };
  const done = s?.status === 'done' && s.text;
  return (
    <span className={`ocr${className ? ` ${className}` : ''}`}>
      <button type="button" className="link-btn ocr-btn" disabled={busy || running} aria-expanded={done ? open : undefined} onClick={() => (done ? setOpen(!open) : void start())}>
        <Icon name="file" size={13} /> {busy || running ? 'Распознаю текст…' : done ? (open ? 'Скрыть текст' : 'Показать текст') : 'Распознать текст'}
      </button>
      {done && open && <button type="button" className="link-btn ocr-btn" onClick={() => void copy()}>{copied ? 'Скопировано' : 'Скопировать'}</button>}
      {(err || s?.reason) && !running && <span className="ocr-note" role="status">{err || s?.reason}</span>}
      {done && open && <span className="ocr-text" tabIndex={0} role="region" aria-label="Распознанный текст">{s.text}</span>}
    </span>
  );
}
