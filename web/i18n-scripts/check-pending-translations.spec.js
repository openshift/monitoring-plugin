/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  computePendingReport,
  parseLanguagesFile,
  localeDirFor,
  assertValidCatalog,
} = require('./check-pending-translations');

// Builds an isolated fixture tree (outside the repo, under the OS temp dir) so these
// tests never read or write real locale files. Every root this creates is tracked and
// removed in the afterEach below.
const fixtureRoots = [];

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pending-translations-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

function makeFixture({ languages = ["'es'", "'zh-cn'"], namespaces = {} } = {}) {
  const root = mkTempRoot();

  fs.writeFileSync(
    path.join(root, 'languages.sh'),
    `export LANGUAGES=( ${languages.join(' ')} )\n`,
  );

  const localesDir = path.join(root, 'locales');
  fs.mkdirSync(path.join(localesDir, 'en'), { recursive: true });

  for (const [nsFile, langs] of Object.entries(namespaces)) {
    fs.writeFileSync(path.join(localesDir, 'en', nsFile), JSON.stringify(langs.en));

    for (const [lang, content] of Object.entries(langs)) {
      if (lang === 'en') continue;
      if (content === undefined) continue; // simulate missing file entirely

      const dir = path.join(localesDir, lang);
      fs.mkdirSync(dir, { recursive: true });

      if (content === 'MALFORMED') {
        fs.writeFileSync(path.join(dir, nsFile), '{ not valid json');
      } else {
        fs.writeFileSync(path.join(dir, nsFile), JSON.stringify(content));
      }
    }
  }

  return {
    root,
    languagesShPath: path.join(root, 'languages.sh'),
    localesDir,
  };
}

describe('parseLanguagesFile', () => {
  it('extracts single- and double-quoted language codes', () => {
    const fixture = makeFixture({ languages: ["'ja'", '"zh-cn"', "'ko'"] });
    expect(parseLanguagesFile(fixture.languagesShPath)).toEqual(['ja', 'zh-cn', 'ko']);
  });

  it('throws when the LANGUAGES array is missing', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, '#!/bin/bash\necho no array here\n');

    expect(() => parseLanguagesFile(languagesShPath)).toThrow(/LANGUAGES/);
  });

  it('rejects an unquoted/bare entry instead of silently dropping it', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, "export LANGUAGES=( 'ja' zh-cn 'ko' )\n");

    expect(() => parseLanguagesFile(languagesShPath)).toThrow(/Unsupported syntax/);
  });

  it('rejects a variable reference inside the array', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, "export LANGUAGES=( 'ja' $EXTRA_LANG 'ko' )\n");

    expect(() => parseLanguagesFile(languagesShPath)).toThrow(/Unsupported syntax/);
  });

  it('rejects trailing unsupported content after the last quoted entry', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, "export LANGUAGES=( 'ja' 'ko' # comment )\n");

    expect(() => parseLanguagesFile(languagesShPath)).toThrow(/Unsupported syntax/);
  });

  it('rejects a malformed language code', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, "export LANGUAGES=( 'ja' 'not_a_lang_code!' )\n");

    expect(() => parseLanguagesFile(languagesShPath)).toThrow(/Invalid language code/);
  });

  it('rejects a duplicate language code', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, "export LANGUAGES=( 'ja' 'es' 'ja' )\n");

    expect(() => parseLanguagesFile(languagesShPath)).toThrow(/Duplicate language code "ja"/);
  });

  it('accepts a hyphenated dialect code like the real zh-cn entry', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(languagesShPath, "export LANGUAGES=( 'zh-cn' )\n");

    expect(parseLanguagesFile(languagesShPath)).toEqual(['zh-cn']);
  });

  it('ignores a commented-out LANGUAGES example and matches the active assignment', () => {
    const root = mkTempRoot();
    const languagesShPath = path.join(root, 'languages.sh');
    fs.writeFileSync(
      languagesShPath,
      "#!/bin/bash\n# Example: LANGUAGES=( 'fr' )\n\nexport LANGUAGES=( 'ja' 'zh-cn' 'ko' 'fr' 'es' )\n",
    );

    expect(parseLanguagesFile(languagesShPath)).toEqual(['ja', 'zh-cn', 'ko', 'fr', 'es']);
  });
});

describe('assertValidCatalog', () => {
  it('accepts a flat object of string values', () => {
    expect(() => assertValidCatalog({ a: 'A', b: 'B' }, 'fake.json')).not.toThrow();
  });

  it('rejects null', () => {
    expect(() => assertValidCatalog(null, 'fake.json')).toThrow(/flat JSON object/);
  });

  it('rejects an array', () => {
    expect(() => assertValidCatalog(['A', 'B'], 'fake.json')).toThrow(/flat JSON object/);
  });

  it('rejects a nested object value', () => {
    expect(() => assertValidCatalog({ a: { nested: 'A' } }, 'fake.json')).toThrow(
      /is not a string/,
    );
  });

  it('rejects a non-string value', () => {
    expect(() => assertValidCatalog({ a: 42 }, 'fake.json')).toThrow(/is not a string/);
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
});

describe('computePendingReport', () => {
  it('counts missing keys as pending', () => {
    const fixture = makeFixture({
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B', c: 'C' },
          es: { a: 'A translated' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.missing).toBe(2); // b, c
    expect(report.languages.es.empty).toBe(0);
    expect(report.languages.es.pending).toBe(2);
    expect(report.languages.es.translationRequired).toBe(true);
  });

  it('counts empty translation values as pending', () => {
    const fixture = makeFixture({
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A translated', b: '' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.missing).toBe(0);
    expect(report.languages.es.empty).toBe(1);
    expect(report.languages.es.pending).toBe(1);
  });

  it('does not flag a translation merely because it equals the English value', () => {
    const fixture = makeFixture({
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'Red Hat' },
          es: { a: 'A traducido', b: 'Red Hat' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.pending).toBe(0);
    expect(report.languages.es.translationRequired).toBe(false);
  });

  it('counts keys present in translation but removed from English as stale, not pending', () => {
    const fixture = makeFixture({
      namespaces: {
        'ns.json': {
          en: { a: 'A' },
          es: { a: 'A traducido', old: 'Viejo' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.stale).toBe(1);
    expect(report.languages.es.pending).toBe(0);
  });

  it('treats a missing locale directory as fully untranslated', () => {
    const fixture = makeFixture({
      languages: ["'es'", "'ko'"],
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A translated', b: 'B translated' },
          // ko intentionally omitted -> no locales/ko directory at all
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.ko.missing).toBe(2);
    expect(report.languages.ko.pending).toBe(2);
    expect(report.languages.ko.translationRequired).toBe(true);
    expect(report.languages.es.pending).toBe(0);
  });

  it('treats a missing namespace file (but existing locale dir) as fully untranslated', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        'ns-a.json': { en: { a: 'A' }, es: { a: 'A translated' } },
        'ns-b.json': { en: { x: 'X' }, es: undefined },
      },
    });
    // ns-b.json never gets written for es, but locales/es/ already exists because of ns-a.
    fs.mkdirSync(path.join(fixture.localesDir, 'es'), { recursive: true });

    const report = computePendingReport(fixture);

    expect(report.languages.es.missing).toBe(1); // "x" from ns-b.json
    expect(report.languages.es.pending).toBe(1);
  });

  it('supports multiple namespace files without hardcoding filenames', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        'nav.json': { en: { home: 'Home' }, es: { home: '' } },
        'alerts.json': { en: { fire: 'Fire' }, es: {} },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.totalKeys).toBe(2);
    expect(report.languages.es.pending).toBe(2); // 1 empty (nav) + 1 missing (alerts)
  });

  it('breaks pending counts down per namespace, not just aggregated per language', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        'nav.json': { en: { home: 'Home', about: 'About' }, es: { home: 'Inicio' } },
        'alerts.json': { en: { fire: 'Fire' }, es: { fire: 'Fuego' } },
      },
    });

    const report = computePendingReport(fixture);

    // Aggregated: 1 pending total. Without a per-namespace breakdown this could mask,
    // for example, one namespace silently losing a key while another gains one.
    expect(report.languages.es.pending).toBe(1);
    expect(report.languages.es.namespaces.nav).toEqual({
      totalKeys: 2,
      missing: 1,
      empty: 0,
      stale: 0,
      pending: 1,
    });
    expect(report.languages.es.namespaces.alerts).toEqual({
      totalKeys: 1,
      missing: 0,
      empty: 0,
      stale: 0,
      pending: 0,
    });
  });

  it('throws on malformed JSON in a target translation file', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        'ns.json': { en: { a: 'A' }, es: 'MALFORMED' },
      },
    });

    expect(() => computePendingReport(fixture)).toThrow(/Failed to parse JSON/);
  });

  it('aggregates totalPending and translationRequired across languages', () => {
    const fixture = makeFixture({
      languages: ["'es'", "'fr'"],
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A', b: 'B' },
          fr: { a: 'A' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.pending).toBe(0);
    expect(report.languages.fr.pending).toBe(1);
    expect(report.totalPending).toBe(1);
    expect(report.translationRequired).toBe(true);
  });

  it('reports totalPending=0 and translationRequired=false when every language is fully translated', () => {
    const fixture = makeFixture({
      languages: ["'es'", "'fr'", "'ja'", "'ko'", "'zh-cn'"],
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A es', b: 'B es' },
          fr: { a: 'A fr', b: 'B fr' },
          ja: { a: 'A ja', b: 'B ja' },
          ko: { a: 'A ko', b: 'B ko' },
          zh: { a: 'A zh', b: 'B zh' }, // zh-cn maps to the zh locale directory
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.totalPending).toBe(0);
    expect(report.translationRequired).toBe(false);
    for (const lang of ['es', 'fr', 'ja', 'ko', 'zh-cn']) {
      expect(report.languages[lang].pending).toBe(0);
      expect(report.languages[lang].translationRequired).toBe(false);
    }
  });

  it('does not treat an inherited (non-own) property as present', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        'ns.json': {
          en: { toString: 'A' },
          es: {}, // `toString` is inherited from Object.prototype but not an own key
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.languages.es.missing).toBe(1);
    expect(report.languages.es.pending).toBe(1);
  });

  it('keeps a namespace literally named "__proto__" as its own entry, surviving JSON serialization', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        '__proto__.json': { en: { a: 'A' }, es: {} },
        'nav.json': { en: { home: 'Home' }, es: { home: 'Inicio' } },
      },
    });

    const report = computePendingReport(fixture);
    const namespaces = report.languages.es.namespaces;

    expect(Object.keys(namespaces).sort()).toEqual(['__proto__', 'nav']);
    expect(namespaces.__proto__.pending).toBe(1);
    expect(namespaces.nav.pending).toBe(0);

    // Round-trip through JSON, exactly as the real CLI writes/reads --json reports.
    const roundTripped = JSON.parse(JSON.stringify(report));
    expect(Object.keys(roundTripped.languages.es.namespaces).sort()).toEqual(['__proto__', 'nav']);
    expect(roundTripped.languages.es.namespaces.__proto__.pending).toBe(1);
  });

  it('rejects a non-object English catalog', () => {
    const fixture = makeFixture({
      namespaces: {
        'ns.json': { en: 'not-an-object', es: { a: 'A' } },
      },
    });

    expect(() => computePendingReport(fixture)).toThrow(/flat JSON object/);
  });

  it('rejects a target catalog containing a non-string value', () => {
    const fixture = makeFixture({
      languages: ["'es'"],
      namespaces: {
        'ns.json': { en: { a: 'A' }, es: { a: { nested: true } } },
      },
    });

    expect(() => computePendingReport(fixture)).toThrow(/is not a string/);
  });
});
