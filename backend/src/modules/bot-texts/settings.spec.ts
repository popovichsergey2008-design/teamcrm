import { SETTINGS, settingValue } from './settings';

const def = (k: string) => SETTINGS.find((s) => s.key === k)!;

describe('#5309, п. 5: настройки обучения агента', () => {
  it('время, число в границах, да/нет', () => {
    expect(settingValue(def('meeting.default_due_time'), '17:30')).toBe('17:30');
    expect(() => settingValue(def('meeting.default_due_time'), '25:00')).toThrow();
    expect(settingValue(def('loops.daily_limit'), '7')).toBe(7);
    expect(() => settingValue(def('loops.daily_limit'), 0)).toThrow();
    expect(settingValue(def('catcher.enabled'), false)).toBe(false);
    expect(() => settingValue(def('catcher.enabled'), 'нет')).toThrow();
  });
  it('по умолчанию — как было в коде', () => {
    expect(def('meeting.max_auto_tasks').default).toBe(10);
    expect(def('loops.daily_limit').default).toBe(5);
  });
});
