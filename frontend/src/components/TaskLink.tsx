import type { ReactNode } from 'react';
import { api } from '../lib/api';
import { navigate } from '../lib/router';
import { toastSaved } from '../lib/notifications';

/**
 * #5074: открыть задачу по одному номеру — проект узнаём у сервера. Нужна там, где задача
 * упомянута по названию, а проекта под рукой нет (план дня, сводки, «не вошло»).
 */
export async function openTaskById(taskId: string, projectId?: string | null): Promise<void> {
  if (projectId) { navigate({ section: 'projects', projectId: String(projectId), taskId: String(taskId) }); return; }
  try {
    const t = await api.taskBrief(String(taskId));
    navigate({ section: 'projects', projectId: String(t.projectId), taskId: String(taskId) });
  } catch {
    toastSaved('Задача не открылась', 'возможно, её удалили или у вас нет к ней доступа');
  }
}

const LINK = {
  background: 'none', border: 0, padding: 0, margin: 0, font: 'inherit', color: 'inherit', textAlign: 'left' as const,
  cursor: 'pointer', textDecoration: 'underline', textDecorationStyle: 'dotted' as const, textUnderlineOffset: 3,
};

/** Название задачи ссылкой на её карточку. Без номера — просто текст. */
export function TaskLink({ taskId, projectId, children, className }: {
  taskId?: string | null; projectId?: string | null; children: ReactNode; className?: string;
}) {
  if (!taskId) return <>{children}</>;
  return (
    // стиль на месте: общий CSS первого экрана упёрся в предел веса (budget)
    <button type="button" className={`task-link${className ? ` ${className}` : ''}`} title="Открыть задачу" style={LINK}
      onClick={(e) => { e.stopPropagation(); void openTaskById(taskId, projectId); }}>
      {children}
    </button>
  );
}
