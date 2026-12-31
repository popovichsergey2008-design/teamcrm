import { useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ChevronsUpDown } from 'lucide-react';
import { Icon } from './Icon';
import type { TaskTemplate } from '../types';
import './template-picker.css';

/**
 * Выбор шаблона в форме задачи (#1377): карандаш и корзина — на самой строке шаблона.
 * С мышью появляются по наведению, на телефоне видны всегда: навести там нечем.
 */
export function TemplatePicker({ templates, value, onPick, onEdit, onDelete }: {
  templates: TaskTemplate[];
  value: string;
  onPick: (id: string) => void;
  onEdit: (t: TaskTemplate) => void;
  onDelete: (t: TaskTemplate) => void;
}) {
  const [open, setOpen] = useState(false);
  const chosen = templates.find((t) => String(t.id) === value);
  const act = (fn: () => void) => { setOpen(false); fn(); };
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger className="ui-select-trigger ui-input-md tv2-wide" aria-label="Шаблон задачи">
        <span className="ui-select-value">{chosen?.name ?? 'Без шаблона'}</span>
        <span className="ui-select-icon"><ChevronsUpDown size={14} /></span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="ui-positioner" sideOffset={4} align="start">
          <Menu.Popup className="ui-popup ui-menu tplp">
            <Menu.Item className="ui-menu-item" onClick={() => onPick('')}><span className="ui-menu-label">Без шаблона</span></Menu.Item>
            {templates.map((t) => (
              <div key={t.id} className="tplp-row">
                <Menu.Item className="ui-menu-item tplp-main" onClick={() => onPick(String(t.id))}>
                  <span className="ui-menu-label">
                    {t.name}
                    <small>{aboutTemplate(t)}</small>
                  </span>
                </Menu.Item>
                <Menu.Item className="ui-menu-item tplp-act" onClick={() => act(() => onEdit(t))} title="Изменить шаблон" aria-label={`Изменить шаблон «${t.name}»`}>
                  <Icon name="edit" size={14} />
                </Menu.Item>
                <Menu.Item className="ui-menu-item tplp-act" onClick={() => act(() => onDelete(t))} title="Удалить шаблон" aria-label={`Удалить шаблон «${t.name}»`}>
                  <Icon name="trash" size={14} />
                </Menu.Item>
              </div>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** Вторая строка: откуда шаблон и что он подставит. */
function aboutTemplate(t: TaskTemplate): string {
  return [
    t.auto_tasks ? `собран по ${t.auto_tasks} похожим задачам` : '',
    t.project_name ? `проект «${t.project_name}»` : '',
    t.assignee_name ?? '',
    t.used_count ? `использован: ${t.used_count}` : '',
  ].filter(Boolean).join(' · ');
}
