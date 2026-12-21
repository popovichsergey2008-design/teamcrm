import { useEffect, useState, type ReactNode } from 'react';

/**
 * Картинка или видео из хранилища — с токеном.
 *
 * Файлы лежат за авторизацией, и обычный `<img src="/api/files/…">` получает отказ:
 * браузер идёт за картинкой без заголовка Authorization. Поэтому тянем блоб сами и
 * показываем его. Ссылку освобождаем при размонтировании — иначе на длинной ленте
 * вложений память течёт.
 */
export function AuthedMedia({ fileId, name, mime, className, onOpen, bare, fallback }: {
  fileId: string;
  name: string;
  mime: string;
  className?: string;
  /** Нажатие — обычно «открыть во весь экран». Без него медиа не кликается. */
  onOpen?: (p: { url: string; name: string; mime: string }) => void;
  /** Просто картинка, без кнопки: для мест внутри другой кнопки (логотип в шапке, #4875). */
  bare?: boolean;
  /** Что показать, пока грузится или если не загрузилось (только с bare). */
  fallback?: ReactNode;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    let objectUrl = '';
    fetchBlob(fileId)
      .then((blob) => {
        if (dead) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [fileId]);

  if (bare) return url && !failed ? <img className={className} src={url} alt="" aria-hidden="true" draggable={false} /> : <>{fallback ?? null}</>;
  if (failed) return <span className="dim">Не удалось загрузить «{name}»</span>;
  if (!url) return <span className={`media-skeleton ${className ?? ''}`} aria-hidden="true" />;

  // Видео показываем проигрывателем прямо на месте: раньше запись из чата уезжала
  // в задачу правильно, но выглядела строкой с именем файла — и человек считал,
  // что она не приложилась вовсе.
  if (mime.startsWith('video/')) {
    return <video className={`media-video ${className ?? ''}`} src={url} controls preload="metadata" />;
  }
  return (
    <button
      type="button"
      className={`media-thumb ${className ?? ''}`}
      onClick={() => onOpen?.({ url, name, mime })}
      title={onOpen ? 'Открыть во весь экран' : name}
    >
      <img src={url} alt={name} />
    </button>
  );
}

/** Скачивание с токеном живёт здесь же: два места делали одно и то же по-разному. */
/**
 * #5435 п. 4: один и тот же файл за сессию качаем один раз — аватар в меню, в списке чатов
 * и в карточке раньше тянулся заново в каждом месте (по 100+ КБ). Небольшие файлы держим
 * в памяти (до 60 штук); ошибку не запоминаем.
 */
const blobCache = new Map<string, Promise<Blob>>();
export async function fetchBlob(fileId: string): Promise<Blob> {
  const hit = blobCache.get(fileId);
  if (hit) { blobCache.delete(fileId); blobCache.set(fileId, hit); return hit; }
  const p = import('../lib/api').then(({ api }) => api.authedBlob(`/api/files/${fileId}`));
  blobCache.set(fileId, p);
  p.then((b) => { if (b.size > 2_000_000) blobCache.delete(fileId); }, () => blobCache.delete(fileId));
  while (blobCache.size > 60) blobCache.delete(blobCache.keys().next().value as string);
  return p;
}
