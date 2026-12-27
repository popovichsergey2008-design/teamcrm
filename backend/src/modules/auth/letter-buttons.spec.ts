import { careLetter } from './care-letters';
import { enCare, enConfirm, enSpace, enThanks, enTrial, enUnpaid, enWelcome } from './letters-en';
import { stuckSpaceLetter, stuckVerifyLetter } from './stuck-letters';
import { trialLetter, trialLettersOn } from './trial-letters';
import { thanksLetter, welcomeLetter } from './welcome-letters';

const end = new Date('2027-01-05T12:00:00Z');
const facts = { workspace: 'Ромашка', firstTask: true, invited: false };
/** Кнопки письма: [подпись, адрес]. */
const buttons = (html: string) => [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[2], m[1]]);

describe('#5669, #5670: в каждом письме одна кнопка, и она ведёт в свой раздел', () => {
  const prev = process.env.APP_BASE_URL;
  afterEach(() => { if (prev === undefined) delete process.env.APP_BASE_URL; else process.env.APP_BASE_URL = prev; });

  it('русские → app.qevo.one', () => {
    process.env.APP_BASE_URL = 'https://app.qevo.one';
    const b = 'https://app.qevo.one';
    const all: [string, { html: string; text: string }, string, string][] = [
      ['шаг', stuckVerifyLetter(`${b}/?verify=x`), 'Подтвердить почту', `${b}/?verify=x`],
      ['пространство', stuckSpaceLetter(), 'Назвать пространство', `${b}/focus`],
      ['приветствие', welcomeLetter('Анна'), 'Создать первую задачу', `${b}/projects?new=task`],
      ['спасибо', thanksLetter('Анна', facts), 'Открыть мои проекты', `${b}/projects`],
      ['доработать', careLetter('a', 'Анна'), 'Спросить QEVO-бота', `${b}/chat/qevobot`],
      ['вопрос', careLetter('b', 'Анна'), 'Открыть мои задачи', `${b}/tasks`],
      ['помешало', careLetter('c', 'Анна'), 'Войти в Qevo', `${b}/login`],
      ['заканчивается', trialLetter(1, 'Анна', end, null), 'Выбрать тариф', `${b}/settings/billing`],
      ['закончился', trialLetter(2, 'Анна', end, null), 'Выбрать тариф', `${b}/settings/billing`],
    ];
    for (const [name, l, label, url] of all) {
      expect([name, buttons(l.html)]).toEqual([name, [[label, url]]]);
      expect(l.text).toContain(`${label}: ${url}`);
      expect(l.text.endsWith('Евгения, команда Qevo')).toBe(true);
    }
  });

  it('английские → web.qevo.app, без русских букв', () => {
    process.env.APP_BASE_URL = 'https://web.qevo.app/';
    const b = 'https://web.qevo.app';
    const all: [string, { subject: string; html: string; text: string }, string, string][] = [
      ['1', enConfirm('Ann Lee', 'ann@x.com', `${b}/?verify=x`), 'Confirm email', `${b}/?verify=x`],
      ['2', enSpace('Ann'), 'Name your workspace', `${b}/focus`],
      ['3', enWelcome('Ann'), 'Create your first task', `${b}/projects?new=task`],
      ['4', enThanks('Ann', facts), 'Open my projects', `${b}/projects`],
      ['5', enCare('a', 'Ann'), 'Ask the QEVO bot', `${b}/chat/qevobot`],
      ['6', enCare('b', 'Ann'), 'Open my tasks', `${b}/tasks`],
      ['7', enCare('c', 'Ann'), 'Sign in to Qevo', `${b}/login`],
      ['8', enTrial(1, 'Ann', end, null), 'Choose a plan', `${b}/settings/billing`],
      ['9', enUnpaid('Ann', end), 'Pay now', `${b}/settings/billing`],
      ['10', enTrial(2, 'Ann', end, null), 'Choose a plan', `${b}/settings/billing`],
    ];
    for (const [name, l, label, url] of all) {
      expect([name, buttons(l.html)]).toEqual([name, [[label, url]]]);
      expect(l.subject + l.text).not.toMatch(/[А-Яа-яЁё]/);
      expect(l.text).toMatch(/^Hi Ann! /);
    }
  });

  it('без имени — Hello!; что сделано — по правде; дата словами', () => {
    expect(enWelcome('ann77', 'ann77@x.com').text).toMatch(/^Hello! This is Evgeniia/);
    expect(enThanks(null, { firstTask: false, invited: false }).text).toContain("you've already created a workspace. Thank");
    expect(enThanks(null, { firstTask: true, invited: true }).text).toContain('created a workspace, created your first task and invited your teammates');
    expect(enTrial(1, null, end, 'America/New_York').text).toContain('ends on January 5.');
  });

  it('письма о пробном: русские включены, английские — только по «on»', () => {
    expect(trialLettersOn({})).toBe(true);
    expect(trialLettersOn({ TRIAL_LETTERS: 'off' })).toBe(false);
    expect(trialLettersOn({ APP_LOCALE: 'en' })).toBe(false);
    expect(trialLettersOn({ APP_LOCALE: 'en', TRIAL_LETTERS: 'on' })).toBe(true);
  });
});
