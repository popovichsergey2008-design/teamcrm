import { useEffect, useState } from 'react';
import { api, ApiError, TagItem } from '../lib/api';
import { assignable } from '../lib/assignable';
import type { Project, TaskTemplate, User } from '../types';
import { Icon } from './Icon';
import { PeopleField, peopleOf } from './PeopleField';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Dialog } from './ui/dialog';
import { Field, Textarea } from './ui/field';
import { Input } from './ui/input';
import { Select } from './ui/select';

const PRIORITIES = [
  { value: 'low', label: 'Низкий' }, { value: 'normal', label: 'Обычный' },
  { value: 'high', label: 'Высокий' }, { value: 'urgent', label: 'Срочно' },
];

/** Правка шаблона (#1377): всё, что он подставит в задачу, — на одном экране. */
export function TemplateEditDialog({ template, users, onClose, onSaved }: {
  template: TaskTemplate;
  users: User[];
  onClose: () => void;
  onSaved: (t: TaskTemplate) => void;
}) {
  const [f, setF] = useState({
    name: template.name, title: template.title, description: template.description ?? '', priority: template.priority || 'normal',
    assigneeId: String(template.assignee_id ?? ''), projectId: String(template.project_id ?? ''),
    watcherIds: (template.watcher_ids ?? []).map(String), labelIds: (template.label_ids ?? []).map(String),
    days: template.deadline_days ? String(template.deadline_days) : '',
    estimate: template.estimate_hours ? String(Number(template.estimate_hours)) : '',
    checklist: (template.checklist ?? []).join('\n'), requiresApproval: template.requires_approval,
  });
  const set = (p: Partial<typeof f>) => setF((s) => ({ ...s, ...p }));
  const [projects, setProjects] = useState<Project[]>([]);
  const [tags, setTags] = useState<TagItem[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.listProjects().then(setProjects).catch(() => undefined);
    api.listTags().then((r) => setTags(r.items)).catch(() => undefined);
  }, []);

  const people = users.map((u) => ({ id: String(u.id), name: u.fullName }));
  const save = async () => {
    if (f.name.trim().length < 2) return setErr('Назовите шаблон — по имени его будут искать');
    setBusy(true); setErr('');
    try {
      // уволенных и убранных в архив сервер не примет: их в шаблоне уже нет
      const live = new Set(people.map((p) => p.id));
      onSaved(await api.updateTaskTemplate(String(template.id), {
        name: f.name.trim(), title: f.title.trim(), description: f.description, priority: f.priority,
        assigneeId: f.assigneeId || null, projectId: f.projectId || null,
        estimateHours: f.estimate ? Number(f.estimate) : null, deadlineDays: f.days ? Math.round(Number(f.days)) : null,
        requiresApproval: f.requiresApproval,
        checklist: f.checklist.split('\n').map((x) => x.trim()).filter(Boolean),
        watcherIds: f.watcherIds.filter((id) => live.has(id)),
        labelIds: tags ? f.labelIds.filter((id) => tags.some((t) => String(t.id) === id)) : f.labelIds,
      }));
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Шаблон не сохранился');
      setBusy(false);
    }
  };

  const tagName = (id: string) => tags?.find((t) => String(t.id) === id)?.name;
  return (
    // события окна не должны доходить до формы под ним: Escape закрыл бы и её
    <div onKeyDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onPaste={(e) => e.stopPropagation()}>
      <Dialog
        open
        size="lg"
        onOpenChange={(o) => { if (!o && !busy) onClose(); }}
        title="Изменить шаблон"
        footer={(
          <>
            <Button variant="ghost" onClick={onClose} disabled={busy}>Отмена</Button>
            <Button variant="primary" onClick={() => void save()} loading={busy}>Сохранить</Button>
          </>
        )}
      >
        <Field label="Название шаблона" htmlFor="tple-name"><Input id="tple-name" value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Название задачи" htmlFor="tple-title" hint="Пусто — в форме останется то, что вы ввели"><Input id="tple-title" value={f.title} maxLength={255} onChange={(e) => set({ title: e.target.value })} /></Field>
        <Field label="Описание"><Textarea rows={4} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
        <div className="tv2-grid2">
          <Field label="Проект">
            <Select ariaLabel="Проект" className="tv2-wide" value={f.projectId} onValueChange={(projectId) => set({ projectId })}
              options={[{ value: '', label: 'Там, где открыта форма' }, ...projects.map((p) => ({ value: String(p.id), label: p.name }))]} />
          </Field>
          <Field label="Исполнитель">
            <Select ariaLabel="Исполнитель" className="tv2-wide" value={f.assigneeId} onValueChange={(assigneeId) => set({ assigneeId })}
              options={[{ value: '', label: 'Не назначен' }, ...assignable(users).map((u) => ({ value: String(u.id), label: u.fullName }))]} />
          </Field>
          <PeopleField label="Наблюдатели" hint="Следят за ходом и получают уведомления" people={peopleOf(f.watcherIds, people)} users={people}
            exclude={f.assigneeId ? [f.assigneeId] : []}
            onAdd={(id) => set({ watcherIds: [...f.watcherIds, id] })} onRemove={(id) => set({ watcherIds: f.watcherIds.filter((x) => x !== id) })} />
          <Field label="Теги">
            <div className="people-chips">
              {f.labelIds.filter(tagName).map((id) => (
                <span key={id} className="people-chip">{tagName(id)}
                  <button type="button" className="people-chip-x" onClick={() => set({ labelIds: f.labelIds.filter((x) => x !== id) })} aria-label={`Убрать тег ${tagName(id)}`}><Icon name="close" size={11} /></button>
                </span>
              ))}
            </div>
            <Select ariaLabel="Добавить тег" className="tv2-wide" value="" onValueChange={(v) => { if (v) set({ labelIds: [...f.labelIds, v] }); }}
              options={[{ value: '', label: '+ добавить' }, ...(tags ?? []).filter((t) => !f.labelIds.includes(String(t.id))).map((t) => ({ value: String(t.id), label: t.name }))]} />
          </Field>
          <Field label="Приоритет"><Select ariaLabel="Приоритет" className="tv2-wide" value={f.priority} onValueChange={(priority) => set({ priority })} options={PRIORITIES} /></Field>
          <Field label="Срок, дней после постановки" htmlFor="tple-days"><Input id="tple-days" type="number" min="0" max="365" value={f.days} onChange={(e) => set({ days: e.target.value })} placeholder="без срока" /></Field>
          <Field label="Оценка, ч" htmlFor="tple-est"><Input id="tple-est" type="number" min="0" step="0.5" value={f.estimate} onChange={(e) => set({ estimate: e.target.value })} placeholder="не задана" /></Field>
        </div>
        <Field label="Чек-лист" hint="Каждый пункт — с новой строки"><Textarea rows={3} value={f.checklist} onChange={(e) => set({ checklist: e.target.value })} /></Field>
        <Checkbox checked={f.requiresApproval} onCheckedChange={(requiresApproval) => set({ requiresApproval })} label="Не завершать задачу без согласования с постановщиком" />
        {err && <div className="tv2-callout tv2-callout-danger" role="alert"><Icon name="alert" size={15} /> {err}</div>}
      </Dialog>
    </div>
  );
}
