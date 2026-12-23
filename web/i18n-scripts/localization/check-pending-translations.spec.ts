import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  assertValidCatalog,
  computePendingReport,
  LanguageReport,
  NamespaceReport,
  PendingReport,
} from './check-pending-translations';

function requireLanguage(report: PendingReport, code: string): LanguageReport {
  const entry = report.languages[code];
  if (!entry) {
    throw new Error(`Expected language "${code}" in report.languages`);
  }
  return entry;
}

function requireNamespace(
  namespaces: Record<string, NamespaceReport>,
  name: string,
): NamespaceReport {
  const entry = namespaces[name];
  if (!entry) {
    throw new Error(`Expected namespace "${name}" in namespaces`);
  }
  return entry;
}

const fixtureRoots: string[] = [];

function mkTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pending-translations-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    const root = fixtureRoots.pop();
    if (root) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

type NamespaceFixture = Record<string, unknown>;

interface MakeFixtureOptions {
  languages?: string[];
  namespaces?: Record<string, NamespaceFixture>;
}

function makeFixture({ languages = ['es', 'zh-cn'], namespaces = {} }: MakeFixtureOptions = {}) {
  const root = mkTempRoot();
  const localesDir = path.join(root, 'locales');
  fs.mkdirSync(path.join(localesDir, 'en'), { recursive: true });

  for (const [nsFile, langs] of Object.entries(namespaces)) {
    fs.writeFileSync(path.join(localesDir, 'en', nsFile), JSON.stringify(langs.en));

    for (const [lang, content] of Object.entries(langs)) {
      if (lang === 'en') continue;
      if (content === undefined) continue;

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
    languages,
    localesDir,
  };
}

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

    expect(requireLanguage(report, 'es').missing).toBe(2);
    expect(requireLanguage(report, 'es').empty).toBe(0);
    expect(requireLanguage(report, 'es').pending).toBe(2);
    expect(requireLanguage(report, 'es').translationRequired).toBe(true);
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

    expect(requireLanguage(report, 'es').missing).toBe(0);
    expect(requireLanguage(report, 'es').empty).toBe(1);
    expect(requireLanguage(report, 'es').pending).toBe(1);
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

    expect(requireLanguage(report, 'es').pending).toBe(0);
    expect(requireLanguage(report, 'es').translationRequired).toBe(false);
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

    expect(requireLanguage(report, 'es').stale).toBe(1);
    expect(requireLanguage(report, 'es').pending).toBe(0);
  });

  it('treats a missing locale directory as fully untranslated', () => {
    const fixture = makeFixture({
      languages: ['es', 'ko'],
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A translated', b: 'B translated' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(requireLanguage(report, 'ko').missing).toBe(2);
    expect(requireLanguage(report, 'ko').pending).toBe(2);
    expect(requireLanguage(report, 'ko').translationRequired).toBe(true);
    expect(requireLanguage(report, 'es').pending).toBe(0);
  });

  it('treats a missing namespace file (but existing locale dir) as fully untranslated', () => {
    const fixture = makeFixture({
      languages: ['es'],
      namespaces: {
        'ns-a.json': { en: { a: 'A' }, es: { a: 'A translated' } },
        'ns-b.json': { en: { x: 'X' }, es: undefined },
      },
    });
    fs.mkdirSync(path.join(fixture.localesDir, 'es'), { recursive: true });

    const report = computePendingReport(fixture);

    expect(requireLanguage(report, 'es').missing).toBe(1);
    expect(requireLanguage(report, 'es').pending).toBe(1);
  });

  it('supports multiple namespace files without hardcoding filenames', () => {
    const fixture = makeFixture({
      languages: ['es'],
      namespaces: {
        'nav.json': { en: { home: 'Home' }, es: { home: '' } },
        'alerts.json': { en: { fire: 'Fire' }, es: {} },
      },
    });

    const report = computePendingReport(fixture);

    expect(requireLanguage(report, 'es').totalKeys).toBe(2);
    expect(requireLanguage(report, 'es').pending).toBe(2);
  });

  it('breaks pending counts down per namespace, not just aggregated per language', () => {
    const fixture = makeFixture({
      languages: ['es'],
      namespaces: {
        'nav.json': { en: { home: 'Home', about: 'About' }, es: { home: 'Inicio' } },
        'alerts.json': { en: { fire: 'Fire' }, es: { fire: 'Fuego' } },
      },
    });

    const report = computePendingReport(fixture);

    expect(requireLanguage(report, 'es').pending).toBe(1);
    expect(requireLanguage(report, 'es').namespaces.nav).toEqual({
      totalKeys: 2,
      missing: 1,
      empty: 0,
      stale: 0,
      pending: 1,
    });
    expect(requireLanguage(report, 'es').namespaces.alerts).toEqual({
      totalKeys: 1,
      missing: 0,
      empty: 0,
      stale: 0,
      pending: 0,
    });
  });

  it('throws on malformed JSON in a target translation file', () => {
    const fixture = makeFixture({
      languages: ['es'],
      namespaces: {
        'ns.json': { en: { a: 'A' }, es: 'MALFORMED' },
      },
    });

    expect(() => computePendingReport(fixture)).toThrow(/Failed to parse JSON/);
  });

  it('aggregates totalPending and translationRequired across languages', () => {
    const fixture = makeFixture({
      languages: ['es', 'fr'],
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A', b: 'B' },
          fr: { a: 'A' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(requireLanguage(report, 'es').pending).toBe(0);
    expect(requireLanguage(report, 'fr').pending).toBe(1);
    expect(report.totalPending).toBe(1);
    expect(report.translationRequired).toBe(true);
  });

  it('reports totalPending=0 and translationRequired=false when every language is fully translated', () => {
    const fixture = makeFixture({
      languages: ['es', 'fr', 'ja', 'ko', 'zh-cn'],
      namespaces: {
        'ns.json': {
          en: { a: 'A', b: 'B' },
          es: { a: 'A es', b: 'B es' },
          fr: { a: 'A fr', b: 'B fr' },
          ja: { a: 'A ja', b: 'B ja' },
          ko: { a: 'A ko', b: 'B ko' },
          zh: { a: 'A zh', b: 'B zh' },
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(report.totalPending).toBe(0);
    expect(report.translationRequired).toBe(false);
    for (const lang of ['es', 'fr', 'ja', 'ko', 'zh-cn']) {
      expect(requireLanguage(report, lang).pending).toBe(0);
      expect(requireLanguage(report, lang).translationRequired).toBe(false);
    }
  });

  it('does not treat an inherited (non-own) property as present', () => {
    const fixture = makeFixture({
      languages: ['es'],
      namespaces: {
        'ns.json': {
          en: { toString: 'A' },
          es: {},
        },
      },
    });

    const report = computePendingReport(fixture);

    expect(requireLanguage(report, 'es').missing).toBe(1);
    expect(requireLanguage(report, 'es').pending).toBe(1);
  });

  it('keeps a namespace literally named "__proto__" as its own entry, surviving JSON serialization', () => {
    const fixture = makeFixture({
      languages: ['es'],
      namespaces: {
        '__proto__.json': { en: { a: 'A' }, es: {} },
        'nav.json': { en: { home: 'Home' }, es: { home: 'Inicio' } },
      },
    });

    const report = computePendingReport(fixture);
    const namespaces = requireLanguage(report, 'es').namespaces;

    expect(Object.keys(namespaces).sort()).toEqual(['__proto__', 'nav']);
    expect(requireNamespace(namespaces, '__proto__').pending).toBe(1);
    expect(requireNamespace(namespaces, 'nav').pending).toBe(0);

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
      languages: ['es'],
      namespaces: {
        'ns.json': { en: { a: 'A' }, es: { a: { nested: true } } },
      },
    });

    expect(() => computePendingReport(fixture)).toThrow(/is not a string/);
  });

  it('uses the canonical LANGUAGES list when no override is given', () => {
    const fixture = makeFixture({
      languages: ['ja', 'zh-cn', 'ko', 'fr', 'es'],
      namespaces: {
        'ns.json': { en: { a: 'A' }, ja: { a: 'A' }, zh: { a: 'A' }, ko: { a: 'A' }, fr: {} },
      },
    });

    const report = computePendingReport({ localesDir: fixture.localesDir });

    expect(Object.keys(report.languages).sort()).toEqual(['es', 'fr', 'ja', 'ko', 'zh-cn']);
  });

  it('rejects an invalid language code in an injected language list', () => {
    const fixture = makeFixture({ languages: ['es'], namespaces: {} });

    expect(() =>
      computePendingReport({ localesDir: fixture.localesDir, languages: ['not_a_lang_code!'] }),
    ).toThrow(/Invalid language code/);
  });

  it('rejects a duplicate language code in an injected language list', () => {
    const fixture = makeFixture({ languages: ['es'], namespaces: {} });

    expect(() =>
      computePendingReport({ localesDir: fixture.localesDir, languages: ['es', 'fr', 'es'] }),
    ).toThrow(/Duplicate language code "es"/);
  });

  it('identifies an empty English namespace even when nothing else is pending', () => {
    const { localesDir } = makeFixture({ namespaces: { 'empty.json': { en: {} } } });
    expect(() => computePendingReport({ localesDir })).toThrow(
      `Empty English namespace: ${path.join(localesDir, 'en', 'empty.json')}`,
    );
  });

  it('rejects an empty injected language list', () => {
    const fixture = makeFixture({ languages: ['es'], namespaces: {} });

    expect(() => computePendingReport({ localesDir: fixture.localesDir, languages: [] })).toThrow(
      /Language list is empty/,
    );
  });
});

describe('module import safety', () => {
  it('does not execute CLI behavior merely by importing the module', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      vi.resetModules();
      await vi.importActual('./check-pending-translations');
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });
});

const CLI_TIMEOUT_MS = 30_000;

describe('CLI', { timeout: CLI_TIMEOUT_MS + 5_000 }, () => {
  const webDir = path.join(__dirname, '..', '..');
  const tsNodeBin = path.join(webDir, 'node_modules', '.bin', 'ts-node');
  const tsconfigPath = path.join(__dirname, 'tsconfig.json');
  const realScriptPath = path.join(__dirname, 'check-pending-translations.ts');
  const realLanguagesPath = path.join(__dirname, 'languages.ts');

  function runCli(args: string[], scriptPath: string = realScriptPath) {
    const result = spawnSync(tsNodeBin, ['-T', '--project', tsconfigPath, scriptPath, ...args], {
      cwd: webDir,
      encoding: 'utf8',
      timeout: CLI_TIMEOUT_MS,
    });

    if (result.error) {
      throw new Error(
        `Failed to spawn ts-node CLI (${result.error.message}).\n` +
          `stdout: ${result.stdout}\nstderr: ${result.stderr}`,
      );
    }
    if (result.signal) {
      throw new Error(
        `ts-node CLI was killed by signal ${result.signal} ` +
          `(possible timeout after ${CLI_TIMEOUT_MS}ms).\n` +
          `stdout: ${result.stdout}\nstderr: ${result.stderr}`,
      );
    }

    return result;
  }

  function makeCliFixtureScript(options: { withEnglishLocale?: boolean } = {}) {
    const { withEnglishLocale = true } = options;
    const root = mkTempRoot();
    const scriptsDir = path.join(root, 'i18n-scripts', 'localization');
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.copyFileSync(realScriptPath, path.join(scriptsDir, 'check-pending-translations.ts'));
    fs.copyFileSync(realLanguagesPath, path.join(scriptsDir, 'languages.ts'));

    if (withEnglishLocale) {
      fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
      fs.mkdirSync(path.join(root, 'locales', 'es'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'locales', 'en', 'nav.json'),
        JSON.stringify({ home: 'Home' }),
      );
      fs.writeFileSync(path.join(root, 'locales', 'es', 'nav.json'), JSON.stringify({ home: '' }));
    }

    return path.join(scriptsDir, 'check-pending-translations.ts');
  }

  it('-h/--help prints usage and ignores unrecognized flags, matching the JS reference', () => {
    const result = runCli(['--bogus-flag', '--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Report pending translations per language/);
  });

  it('--json prints only valid JSON on stdout and exits 0, using the canonical LANGUAGES list', () => {
    const scriptPath = makeCliFixtureScript();
    const result = runCli(['--json'], scriptPath);

    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.languages.es.namespaces.nav.pending).toBe(1);
    expect(Object.keys(parsed.languages).sort()).toEqual(['es', 'fr', 'ja', 'ko', 'zh-cn']);
  });

  it('exits non-zero with a stderr message and no stdout report on failure', () => {
    const scriptPath = makeCliFixtureScript({ withEnglishLocale: false });
    const result = runCli([], scriptPath);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/check-pending-translations failed:.*English locale directory/);
  });
});
