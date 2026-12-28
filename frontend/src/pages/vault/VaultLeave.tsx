import { useEffect, useState } from 'react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { Dialog } from '../../components/ui/dialog';
import { OptionSelect } from '../../components/ui/option-select';
import { navigate } from '../../lib/router';
import { toastSaved } from '../../lib/notifications';
import { vaultApi, type VLeaveRow } from '../../lib/vault-api';
import { errText, useTeam } from './parts';
import './vault.css';

const DO: Record<string, string> = { email: 'заменить почту на корпоративную', phone: 'заменить телефон на корпоративный', password: 'сменить пароль', owner: 'передать права владельца' };

/** Окно перед отключением сотрудника: какие доступы под угрозой и кому их передать (#5682, п. 5). */
export function VaultLeave({ user, onDone, onClose }: { user: { id: string; fullName: string }; onDone: () => void; onClose: () => void }) {
  const team = useTeam().filter((p) => p.id !== String(user.id));
  const [plan, setPlan] = useState<{ items: VLeaveRow[]; hidden: number } | null>(null);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [task, setTask] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    vaultApi.leavePlan(String(user.id)).then((p) => { setPlan(p); setOwners(Object.fromEntries(p.items.filter((x) => !x.isOwner).map((x) => [x.id, x.owner.id]))); }).catch((e) => setErr(errText(e)));
  }, [user.id]);
  const go = async () => {
    const empty = plan?.items.find((x) => !owners[x.id]);
    if (empty) { setErr(`Выберите нового владельца: ${empty.service}`); return; }
    setBusy(true); setErr('');
    try {
      const r = await vaultApi.leave(String(user.id), { owners, createTask: task });
      toastSaved('Сотрудник отключён, доступы закрыты', r.taskError ? `Задачу создать не получилось: ${r.taskError}` : r.tasks.length ? 'Задача с чек-листом создана' : '');
      onDone();
      if (r.tasks.length === 1) navigate({ section: 'projects', projectId: r.tasks[0].projectId, taskId: r.tasks[0].id });
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  const pick = (value: string, set: (v: string) => void, label: string, empty: string) => (
    <OptionSelect aria-label={label} value={value} onChange={(e) => { setErr(''); set(e.target.value); }}><option value="">{empty}</option>{team.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</OptionSelect>);
  return (
    <Dialog open onOpenChange={(o, why) => { if (!o && why !== 'outside-press') onClose(); }} size="lg" title={`${user.fullName}: что будет с доступами`} description="Перед отключением QEVO собрал доступы, к которым этот человек имел отношение."
      footer={<>{err && <span className="error va-foot-err" role="alert">{err}</span>}<Button variant="ghost" onClick={onClose}>Отмена</Button><Button variant="destructive" disabled={busy || !plan} onClick={() => void go()}>Отключить и закрыть доступы</Button></>}>
      {!plan && !err && <p className="dim">Собираю доступы…</p>}
      {!!plan?.items.length && <>
        {plan.items.length > 1 && <div className="va-resp"><span>Один новый владелец для всех</span>{pick('', (v) => { if (v) setOwners(Object.fromEntries(plan.items.map((x) => [x.id, v]))); }, 'Новый владелец для всех', 'Выбрать для всех')}</div>}
        <div className="va-table-wrap"><table className="va-table va-stack">
          <thead><tr><th>Доступ</th><th>Почему важно</th><th>Что сделать</th><th>Новый владелец</th></tr></thead>
          <tbody>{plan.items.map((x) => (
            <tr key={x.id}><td><b>{x.service}</b></td>
              <td><span className="va-tags">{x.phone && <Badge tone="danger">коды на личный номер</Badge>}{x.mail && <Badge tone="danger">личная почта</Badge>}{x.isOwner && <Badge tone="info">владелец</Badge>}
                {x.isUser && <Badge>пользуется</Badge>}{x.seenAt && <Badge tone="warn">знает пароль с {new Date(x.seenAt).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}</Badge>}</span></td>
              <td>{x.actions.map((a) => DO[a]).join(', ')}</td>
              <td>{pick(owners[x.id] ?? '', (v) => setOwners((o) => ({ ...o, [x.id]: v })), `Новый владелец: ${x.service}`, 'Выберите')}</td></tr>))}</tbody>
        </table></div></>}
      {!!plan?.hidden && <p className="va-note va-note-info">Доступов в закрытых для вас разделах: {plan.hidden}. Их получит владелец пространства.</p>}
      {plan && <><div className="va-note va-note-warn">Права на просмотр паролей закроются сразу после отключения. Пароли, которые человек знает, нужно сменить в самих сервисах. Права на разделы новому владельцу выдаются отдельно.</div>
        <Checkbox checked={task} onCheckedChange={setTask} label={`Создать задачу-чек-лист «Доступы после ухода: ${user.fullName}» новому владельцу, срок 3 дня`} /></>}
    </Dialog>
  );
}
