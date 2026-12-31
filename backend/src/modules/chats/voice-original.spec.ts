import { AppException } from '../../common/http/app-exception';
import { ChatsAiService } from './chats-ai.service';

let chunks = 1;
jest.mock('../meetings/audio.util', () => ({
  extractAudioChunks: async () => ({
    durationSec: 12,
    chunks: Array.from({ length: chunks }, (_, i) => ({ buffer: Buffer.from('mp3'), offsetSec: i * 600, name: `part_00${i}.mp3` })),
  }),
}));

const voice = Buffer.alloc(45_000);
/** Что «слышит» распознавание: по имени файла — сжатый кусок или исходная запись. */
function make(segs: (name: string) => string, plain: (name: string) => string = () => '') {
  const ai = {
    transcribeSegments: jest.fn(async (_t: string, _b: Buffer, name: string) => { const text = segs(name); return text ? [{ start: 0, end: 12, text }] : []; }),
    transcribeAudio: jest.fn(async (_t: string, _b: Buffer, name: string) => plain(name)),
  };
  return { ai, run: (b = voice) => new ChatsAiService({} as never, ai as never).transcribeTimed('2', b, 'v.webm') };
}

describe('голосовое: из сжатого звука ничего не вышло — слушаем исходный файл', () => {
  beforeEach(() => { chunks = 1; });

  it('исходный файл распознался — его текст и метки', async () => {
    const { run } = make((n) => (n === 'v.webm' ? 'Так, уносишь правки' : ''));
    expect(await run()).toMatchObject({ text: 'Так, уносишь правки', segments: [{ start: 0, end: 12 }] });
  });
  it('и он пуст — пробуем вторую модель', async () => {
    const { ai, run } = make(() => '', (n) => (n === 'v.webm' ? 'Привет' : ''));
    expect((await run()).text).toBe('Привет');
    expect(ai.transcribeAudio).toHaveBeenLastCalledWith('2', voice, 'v.webm', undefined, { fast: true });
  });
  it('сжатый распознался — лишнего запроса нет', async () => {
    const { ai, run } = make(() => 'Готово');
    expect((await run()).text).toBe('Готово');
    expect(ai.transcribeSegments).toHaveBeenCalledTimes(1);
  });
  it('пустая запись и длинная запись из кусков исходным файлом не отправляются', async () => {
    const a = make(() => '');
    expect((await a.run(Buffer.alloc(738))).text).toBe('');
    expect(a.ai.transcribeSegments).toHaveBeenCalledTimes(1);
    chunks = 2;
    const b = make(() => '');
    await b.run();
    expect(b.ai.transcribeSegments).toHaveBeenCalledTimes(2);
  });
  it('на счёте нет денег — причина доходит до человека, повторов нет', async () => {
    const { ai, run } = make(() => { throw new AppException('UNPROCESSABLE', 'закончился баланс'); });
    expect(await run()).toMatchObject({ text: '', error: 'закончился баланс' });
    expect(ai.transcribeSegments).toHaveBeenCalledTimes(1);
  });
});
