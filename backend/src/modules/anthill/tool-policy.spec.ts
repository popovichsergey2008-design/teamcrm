import { affectsOthers, autonomyOf, decide, DEFAULT_AUTONOMY, maxRisk, permissionFor, policyOf, TOOL_POLICY, wantsPreview } from './tool-policy';
import { isPermission } from '../security/permissions';

describe('tool-policy', () => {
  it('у каждого права в таблице — настоящее имя права', () => {
    for (const [name, pol] of Object.entries(TOOL_POLICY)) {
      if (typeof pol.permission === 'string') expect([name, isPermission(pol.permission)]).toEqual([name, true]);
    }
    expect(permissionFor('update_task', { assigneeId: '5' })).toBe('task.assign');
    expect(permissionFor('update_task', { deadline: 'x' })).toBe('task.edit');
    expect(permissionFor('create_document', { target: 'notes' })).toBeNull();
  });

  it('неизвестный инструмент — самый строгий', () => {
    expect(policyOf('drop_everything').risk).toBe('high_write');
    expect(affectsOthers('drop_everything', {})).toBe(true);
  });

  it('то, что задевает других, само не выполняется даже в режиме auto', () => {
    const all = autonomyOf({ self: 'auto', tasks: 'auto', messages: 'auto', calendar: 'auto', documents: 'auto' });
    expect(decide('send_message', {}, all)).toBe('confirm');
    expect(decide('create_task', {}, all)).toBe('confirm');
    expect(decide('create_event', { participantIds: ['2'] }, all)).toBe('confirm');
    expect(decide('create_event', { participantIds: [] }, all)).toBe('auto');
    expect(decide('create_document', { target: 'notes' }, all)).toBe('auto');
    expect(decide('create_document', { target: 'chat' }, all)).toBe('confirm');
  });

  it('#5118 п. 5: всё, что увидит другой человек, — только после «Да», режима «без вопросов» нет', () => {
    const all = autonomyOf({ self: 'auto', tasks: 'auto', messages: 'auto', calendar: 'auto', documents: 'auto', mail: 'auto' });
    for (const tool of ['create_task', 'update_task', 'add_comment', 'send_message', 'news_kudos', 'news_poll', 'mail_send', 'invite_link', 'cancel_event']) {
      expect({ tool, mode: decide(tool, { assigneeId: '7', participantIds: ['2'] }, all) }).toEqual({ tool, mode: 'confirm' });
    }
    // личное — сразу, с «Отменить»
    expect(decide('create_sticker', {}, all)).toBe('auto');
    // #5171 п. 1: настройки — карточкой даже в «auto»; «сначала покажи» — карточкой всё
    expect(decide('quiet_hours', {}, all)).toBe('confirm');
    expect(decide('create_sticker', {}, all, true)).toBe('confirm');
  });

  it('по умолчанию сам выполняется только «для себя»', () => {
    expect(decide('create_reminder', {}, DEFAULT_AUTONOMY)).toBe('auto');
    // #4893: регулярная задача — всегда «Включить / Отмена», даже при «auto»
    expect(decide('create_scheduled_task', {}, DEFAULT_AUTONOMY)).toBe('confirm');
    expect(decide('create_event', {}, DEFAULT_AUTONOMY)).toBe('confirm');
    expect(decide('search_tasks', {}, DEFAULT_AUTONOMY)).toBe('auto');
  });

  it('ужесточить можно, мусор в настройке не ломает', () => {
    const a = autonomyOf({ self: 'off', tasks: 'suggest', messages: 'everything' });
    expect(decide('remember', {}, a)).toBe('off');
    expect(decide('create_task', {}, a)).toBe('suggest');
    expect(decide('send_message', {}, a)).toBe('confirm');
  });

  it('риск прогона — самый высокий из шагов', () => {
    expect(maxRisk(['low_write', 'high_write', 'read'])).toBe('high_write');
    expect(maxRisk([])).toBe('read');
  });
});

describe('#5171: просьба сначала показать', () => {
  it.each([
    'Сделай за меня: включи тихие часы уведомлений ночью. Сначала покажи, что сделаешь',
    'поставь напоминание на завтра, только покажи карточку',
    'Сделай это за меня: как включить тихие часы?',
  ])('карточкой: %s', (t) => expect(wantsPreview(t)).toBe(true));
  it.each(['включи тихие часы', 'напомни завтра в 9 позвонить Глебу'])('сразу: %s', (t) => expect(wantsPreview(t)).toBe(false));
});
