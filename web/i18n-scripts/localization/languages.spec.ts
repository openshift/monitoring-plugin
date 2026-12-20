import { LANGUAGES, localeDirFor } from './languages';

describe('LANGUAGES', () => {
  it('exposes a fixed, intentionally ordered list of supported languages', () => {
    expect(LANGUAGES).toEqual(['ja', 'zh-cn', 'ko', 'fr', 'es']);
  });
});

describe('localeDirFor', () => {
  it('maps the zh-cn Memsource code to the zh locale directory', () => {
    expect(localeDirFor('zh-cn')).toBe('zh');
  });

  it('passes through languages with no special mapping', () => {
    expect(localeDirFor('es')).toBe('es');
    expect(localeDirFor('fr')).toBe('fr');
  });

  it('does not resolve an inherited Object.prototype member as a mapping', () => {
    expect(localeDirFor('constructor')).toBe('constructor');
    expect(localeDirFor('toString')).toBe('toString');
  });
});
