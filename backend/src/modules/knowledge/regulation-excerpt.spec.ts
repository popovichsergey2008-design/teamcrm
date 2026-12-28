import { excerptOf } from './regulations.service';

describe('#5517 п. 11: выдержка регламента — чистый текст', () => {
  it('без решёток, звёздочек, картинок, таблиц и повтора заголовка', () => {
    expect(excerptOf('Calendar', '# Calendar\n\nOpen **Calendar** in the menu.\n\n## Week tips\n- **Overlap** — two meetings\n\n![shot](/api/help/img/1.webp)'))
      .toBe('Open Calendar in the menu. Week tips • Overlap — two meetings');
    expect(excerptOf('Keys', '| Key | What |\n|---|---|\n| **C** | New task |')).toBe('Key What C New task');
    expect(excerptOf('Links', 'See [the guide](https://x.y/z) and `Ctrl+K`')).toBe('See the guide and Ctrl+K');
  });
  it('обрезанная на полуслове разметка тоже не видна', () => {
    expect(excerptOf('T', 'Text **bold that was cut')).toBe('Text bold that was cut');
    expect(excerptOf('T', 'Text ![cut](/api/help')).toBe('Text');
  });
});
