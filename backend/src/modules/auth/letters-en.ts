/**
 * #5670: письма зарубежной версии (web.qevo.app). Тексты — дословно из задачи; когда отправлять —
 * те же правила, что у русских. Письма 8–10 включаются TRIAL_LETTERS=on, когда заработает оплата картой.
 */
import type { AuthLetter } from './auth-letters';
import { letterUrl, plainLetter } from './letter-kit';
import { firstName } from './welcome-letters';

export const EN_FROM_NAME = 'Evgeniia, Qevo';
const SIGN = 'Evgeniia, Qevo team';
const ASK_BOT = 'If you have questions, ask the QEVO bot in the app: it can answer almost any question about Qevo.';
const ASK_BOT_REPLY = `${ASK_BOT} If that doesn't help, just reply to this email and I'll help.`;

const hi = (name?: string | null, email?: string | null): string => {
  const n = firstName(name, email);
  return n ? `Hi ${n}!` : 'Hello!';
};
const day = (d: Date, tz?: string | null): string => {
  const f = (timeZone: string) => d.toLocaleDateString('en-US', { day: 'numeric', month: 'long', timeZone });
  try { return f(tz || 'UTC'); } catch { return f('UTC'); }
};

export const enConfirm = (name: string | null, email: string, url: string): AuthLetter => plainLetter('Confirm your email to start using Qevo', [
  `${hi(name, email)} This is Evgeniia from the Qevo team. Thank you for signing up.`,
  'Please confirm your email. After that, enter your name and a name for your workspace, and you can start.',
  { label: 'Confirm email', url },
  "If something didn't work, just reply to this email and tell me what happened. I'll help you sign in. Once you're in, you can ask the QEVO bot almost any question about Qevo.",
  SIGN,
], 'en');

export const enSpace = (name?: string | null, email?: string | null): AuthLetter => plainLetter('Need help setting up your workspace?', [
  `${hi(name, email)} This is Evgeniia from the Qevo team. You signed in, but your workspace doesn't have a name yet.`,
  'Any name will do, and you can change it later.',
  { label: 'Name your workspace', url: letterUrl('names') },
  "If something was unclear or didn't work, reply to this email and I'll help. Once your workspace is ready, you can also ask the QEVO bot in the app: it can answer almost any question about Qevo.",
  SIGN,
], 'en');

export const enWelcome = (name?: string | null, email?: string | null): AuthLetter => plainLetter('Welcome to Qevo', [
  `${hi(name, email)} This is Evgeniia from the Qevo team. Welcome!`,
  "A good first step is to create one real task: what needs to be done, who will do it and when it's due.",
  { label: 'Create your first task', url: letterUrl('newTask') },
  ASK_BOT_REPLY, SIGN,
], 'en');

export function enThanks(name: string | null | undefined, f: { firstTask: boolean; invited: boolean }, email?: string | null): AuthLetter {
  const done = ['created a workspace', ...(f.firstTask ? ['created your first task'] : []), ...(f.invited ? ['invited your teammates'] : [])];
  const list = done.length > 1 ? `${done.slice(0, -1).join(', ')} and ${done[done.length - 1]}` : done[0];
  return plainLetter('Thank you for choosing Qevo', [
    `${hi(name, email)} This is Evgeniia from the Qevo team. I see you've already ${list}. Thank you for choosing us!`,
    'If there is anything we could improve to make Qevo easier for you, just reply to this email. We can also set up a call.',
    { label: 'Open my projects', url: letterUrl('projects') },
    ASK_BOT_REPLY, SIGN,
  ], 'en');
}

export function enCare(step: 'a' | 'b' | 'c', name?: string | null): AuthLetter {
  if (step === 'a') return plainLetter('What should we improve in Qevo for you?', [
    `${hi(name)} This is Evgeniia from the Qevo team. You joined Qevo a few days ago, thank you for choosing us.`,
    'Please tell us what you would change, add or fix. Even small details help. We read every request and build what we can. Just reply to this email.',
    "If you have a question about how something works, ask the QEVO bot: it can answer almost any question about Qevo. If that doesn't help, write to me here.",
    { label: 'Ask the QEVO bot', url: letterUrl('bot') }, SIGN,
  ], 'en');
  if (step === 'b') return plainLetter('One short question from Qevo', [
    `${hi(name)} This is Evgeniia from Qevo again. One short question: what do you find most useful in Qevo? And what don't you use, and why?`,
    'Even a one-line reply helps us decide what to improve first.',
    { label: 'Open my tasks', url: letterUrl('tasks') },
    ASK_BOT_REPLY, SIGN,
  ], 'en');
  return plainLetter('What kept you from getting started with Qevo?', [
    `${hi(name)} This is Evgeniia from the Qevo team. You signed up, but it looks like you haven't opened the app yet.`,
    "What got in the way? Maybe the email didn't arrive, or something was unclear? A one-line reply will help us make it easier.",
    { label: 'Sign in to Qevo', url: letterUrl('login') },
    "If you can't sign in, just reply to this email and I'll help. Once you're in, you can ask the QEVO bot almost any question about Qevo. If that doesn't help, write to me here.",
    SIGN,
  ], 'en');
}

export function enTrial(step: 1 | 2, name: string | null | undefined, endsAt: Date, tz: string | null): AuthLetter {
  const button = { label: 'Choose a plan', url: letterUrl('billing') };
  if (step === 1) return plainLetter('Your Qevo trial ends soon', [
    `${hi(name)} Your trial ends on ${day(endsAt, tz)}. To keep working without interruption, choose a plan.`,
    button,
    `${ASK_BOT} If that doesn't help, or you need help choosing a plan, just reply to this email.`,
    SIGN,
  ], 'en');
  return plainLetter('Your Qevo trial has ended', [
    `${hi(name)} This is Evgeniia from the Qevo team. Your trial has ended. Your data is safe and still there.`,
    'If you want to continue, choose a plan.',
    button,
    'If not, please tell me in one line what was missing or inconvenient. Your answers help us decide what to improve.',
    'If you have questions, ask the QEVO bot in the app or reply to this email.',
    SIGN,
  ], 'en');
}

export const enUnpaid = (name: string | null | undefined, until: Date): AuthLetter => plainLetter("Your Qevo plan hasn't been paid for yet", [
  `${hi(name)} Your plan hasn't been paid for yet. Everything works as usual until ${day(until)}. After that, Qevo switches to read-only mode: you can view your data but not change it. Your data stays safe.`,
  { label: 'Pay now', url: letterUrl('billing') },
  "If the payment doesn't go through, reply to this email and I'll help. For other questions, ask the QEVO bot in the app: it can answer almost any question about Qevo.",
  SIGN,
], 'en');
