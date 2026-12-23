import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { po } from 'gettext-parser';
import { buildTemplateCatalog, exportAllPoFiles, processFile } from './i18n-to-po';
import { countPoFile } from './validate-po-output';

vi.mock('./validate-po-output', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./validate-po-output')>();
  return { ...actual, countPoFile: vi.fn(actual.countPoFile) };
});

const fixtureRoots: string[] = [];

function mkTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-to-po-'));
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

function buildFixture({
  englishNamespaces,
  localeDir,
  existingTranslations,
}: {
  englishNamespaces: Record<string, Record<string, string>>;
  localeDir?: string;
  existingTranslations?: Record<string, Record<string, string>>;
}) {
  const root = mkTempRoot();
  fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });

  for (const [ns, catalog] of Object.entries(englishNamespaces)) {
    fs.writeFileSync(path.join(root, 'locales', 'en', `${ns}.json`), JSON.stringify(catalog));
  }

  if (localeDir && existingTranslations) {
    fs.mkdirSync(path.join(root, 'locales', localeDir), { recursive: true });
    for (const [ns, catalog] of Object.entries(existingTranslations)) {
      fs.writeFileSync(
        path.join(root, 'locales', localeDir, `${ns}.json`),
        JSON.stringify(catalog),
      );
    }
  }

  return root;
}

async function runProcessFile(root: string, ns: string, language: string) {
  const result = await processFile(ns, language, { webRoot: root });
  return { poPath: path.join(root, 'po-files', language, `${ns}.po`), result };
}

describe('buildTemplateCatalog', () => {
  it('blanks every English value when there is no existing translation', () => {
    expect(buildTemplateCatalog({ a: 'A', b: 'B' }, null)).toEqual({ a: '', b: '' });
  });

  it('fills back in a matching existing translation but blanks keys with no match', () => {
    expect(buildTemplateCatalog({ a: 'A', b: 'B' }, { a: 'A es' })).toEqual({ a: 'A es', b: '' });
  });

  it('ignores an existing translation for a key no longer in English', () => {
    expect(buildTemplateCatalog({ a: 'A' }, { a: 'A es', old: 'Viejo' })).toEqual({ a: 'A es' });
  });

  it('does not treat an inherited (non-own) property as a match', () => {
    expect(buildTemplateCatalog({ toString: 'A' }, {})).toEqual({ toString: '' });
  });

  it('preserves __proto__, constructor, toString and hasOwnProperty as real own keys', () => {
    const englishCatalog: Record<string, string> = JSON.parse(
      '{"__proto__":"A","constructor":"B","toString":"C","hasOwnProperty":"D"}',
    );

    const template = buildTemplateCatalog(englishCatalog, null);

    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(Object.prototype.hasOwnProperty.call(template, key)).toBe(true);
      expect(template[key]).toBe('');
    }
  });
});

describe('processFile', () => {
  it('round-trips a translation under its stable key with the English text in the PO', async () => {
    const key = 'Source column tooltip';
    const source = 'Defines how the alert rule is managed.';
    const root = buildFixture({ englishNamespaces: { ns: { [key]: source } } });
    const { poPath, result } = await runProcessFile(root, 'ns', 'ja');
    expect(result.status).toBe('created');
    const parsed = po.parse(fs.readFileSync(poPath));
    const entry = parsed.translations['']?.[key];
    if (!entry) throw new Error('Missing stable message ID');
    expect(entry.comments?.extracted).toContain(source);
    expect(entry.msgstr).toEqual(['']);
    entry.msgstr = ['アラートルールの管理方法を定義します。'];
    const { gettextToI18next } = await import('i18next-conv');
    const imported = await gettextToI18next('ja', po.compile(parsed));
    expect(JSON.parse(imported)).toEqual({ [key]: entry.msgstr[0] });
  });

  it('picks up existing translations from locales/zh/ when exporting for zh-cn', async () => {
    const root = buildFixture({
      englishNamespaces: { ns: { a: 'A', b: 'B' } },
      localeDir: 'zh',
      existingTranslations: { ns: { a: 'A zh' } },
    });

    const { poPath, result } = await runProcessFile(root, 'ns', 'zh-cn');
    expect(result.status).toBe('created');
    const parsed = po.parse(fs.readFileSync(poPath));

    expect(parsed.translations['']?.a?.msgstr).toEqual(['A zh']);
    expect(parsed.translations['']?.b?.msgstr).toEqual(['']);
    expect(fs.existsSync(path.join(root, 'po-files', 'zh-cn', 'ns.po'))).toBe(true);
  });

  it('still works for languages whose locale directory matches the language code', async () => {
    const root = buildFixture({
      englishNamespaces: { ns: { a: 'A', b: 'B' } },
      localeDir: 'es',
      existingTranslations: { ns: { a: 'A es' } },
    });

    const { poPath, result } = await runProcessFile(root, 'ns', 'es');
    expect(result.status).toBe('created');
    const parsed = po.parse(fs.readFileSync(poPath));

    expect(parsed.translations['']?.a?.msgstr).toEqual(['A es']);
    expect(parsed.translations['']?.b?.msgstr).toEqual(['']);
  });

  it('exports an entirely blank catalog for zh-cn when no locales/zh/ directory exists', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A', b: 'B' } } });

    const { poPath, result } = await runProcessFile(root, 'ns', 'zh-cn');
    expect(result.status).toBe('created');
    const parsed = po.parse(fs.readFileSync(poPath));

    expect(parsed.translations['']?.a?.msgstr).toEqual(['']);
    expect(parsed.translations['']?.b?.msgstr).toEqual(['']);
  });

  it('warns and returns skipped without writing anything when the English namespace file does not exist', async () => {
    const root = buildFixture({ englishNamespaces: {} });

    const result = await processFile('missing-ns', 'es', { webRoot: root });

    expect(result.status).toBe('skipped');
    expect(result.status === 'skipped' && result.reason).toMatch(/i18n file does not exist/);
    expect(fs.existsSync(path.join(root, 'po-files', 'es'))).toBe(false);
  });

  it('rejects an invalid namespace/language without touching the filesystem', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A' } } });

    const badNs = await processFile('../etc', 'es', { webRoot: root });
    expect(badNs.status).toBe('failed');
    expect(badNs.status === 'failed' && badNs.error).toMatch(/Invalid namespace/);

    const badLang = await processFile('ns', '../../etc', { webRoot: root });
    expect(badLang.status).toBe('failed');
    expect(badLang.status === 'failed' && badLang.error).toMatch(/Invalid language code/);

    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  });

  it('returns a failed result and removes invalid output when the catalog has no translatable entries', async () => {
    const root = buildFixture({ englishNamespaces: { ns: {} } });

    const result = await processFile('ns', 'es', { webRoot: root });

    expect(result.status).toBe('failed');
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'ns.po'))).toBe(false);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual([]);
  });

  it('replaces an existing PO file atomically when conversion succeeds, leaving no temp artifacts', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A' } } });

    const { poPath } = await runProcessFile(root, 'ns', 'es');
    const firstContent = fs.readFileSync(poPath, 'utf8');

    fs.writeFileSync(
      path.join(root, 'locales', 'en', 'ns.json'),
      JSON.stringify({ a: 'A', c: 'C' }),
    );
    const result = await processFile('ns', 'es', { webRoot: root });

    expect(result.status).toBe('created');
    const secondContent = fs.readFileSync(poPath, 'utf8');
    expect(secondContent).not.toEqual(firstContent);
    expect(secondContent).toMatch(/msgid "c"/);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it('preserves an existing valid PO file byte-for-byte when the next run has an empty catalog', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A' } } });

    const { poPath } = await runProcessFile(root, 'ns', 'es');
    const originalBytes = fs.readFileSync(poPath);

    fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), '{}');
    const result = await processFile('ns', 'es', { webRoot: root });

    expect(result.status).toBe('failed');
    expect(fs.readFileSync(poPath)).toEqual(originalBytes);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it('preserves an existing valid PO file byte-for-byte when the English catalog has a "__proto__" key', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A' } } });

    const { poPath } = await runProcessFile(root, 'ns', 'es');
    const originalBytes = fs.readFileSync(poPath);

    fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), '{"__proto__":"A","other":"B"}');
    const result = await processFile('ns', 'es', { webRoot: root });

    expect(result.status).toBe('failed');
    expect(result.status === 'failed' && result.error).toMatch(/expected 2 English keys/);
    expect(fs.readFileSync(poPath)).toEqual(originalBytes);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it('preserves an existing valid PO file byte-for-byte for constructor/toString/hasOwnProperty keys', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A' } } });

    const { poPath } = await runProcessFile(root, 'ns', 'es');
    const originalBytes = fs.readFileSync(poPath);

    for (const key of ['constructor', 'toString', 'hasOwnProperty']) {
      fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), JSON.stringify({ [key]: 'A' }));
      const result = await processFile('ns', 'es', { webRoot: root });

      expect(result.status).toBe('failed');
      expect(fs.readFileSync(poPath)).toEqual(originalBytes);
      expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
    }
  });

  it('preserves an existing valid PO file byte-for-byte when untranslated count mismatches despite a matching total', async () => {
    const root = buildFixture({ englishNamespaces: { ns: { a: 'A', b: 'B' } } });

    const { poPath } = await runProcessFile(root, 'ns', 'es');
    const originalBytes = fs.readFileSync(poPath);

    vi.mocked(countPoFile).mockReturnValueOnce({ total: 2, untranslated: 0 });
    const result = await processFile('ns', 'es', { webRoot: root });

    expect(result.status).toBe('failed');
    expect(result.status === 'failed' && result.error).toMatch(
      /0 untranslated entries, expected 2/,
    );
    expect(fs.readFileSync(poPath)).toEqual(originalBytes);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it("removes a failed file's own output without touching an unrelated pre-existing PO file", async () => {
    const root = buildFixture({ englishNamespaces: { bad: {} } });
    fs.mkdirSync(path.join(root, 'po-files', 'es'), { recursive: true });
    fs.writeFileSync(path.join(root, 'po-files', 'es', 'other.po'), 'SENTINEL CONTENT');

    const result = await processFile('bad', 'es', { webRoot: root });

    expect(result.status).toBe('failed');
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'bad.po'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'po-files', 'es', 'other.po'), 'utf8')).toBe(
      'SENTINEL CONTENT',
    );
  });
});

describe('exportAllPoFiles', () => {
  it('exports every English namespace for every given language', async () => {
    const root = buildFixture({
      englishNamespaces: { nav: { home: 'Home' }, alerts: { fire: 'Fire' } },
    });

    const result = await exportAllPoFiles({ webRoot: root, languages: ['es', 'fr'] });

    expect(result).toEqual({ status: 'created' });
    for (const lang of ['es', 'fr']) {
      expect(fs.existsSync(path.join(root, 'po-files', lang, 'nav.po'))).toBe(true);
      expect(fs.existsSync(path.join(root, 'po-files', lang, 'alerts.po'))).toBe(true);
    }
  });

  it('processes namespaces in a deterministic sorted order, not filesystem enumeration order', async () => {
    const root = mkTempRoot();
    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
    fs.writeFileSync(path.join(root, 'locales', 'en', 'good.json'), JSON.stringify({ a: 'A' }));
    fs.writeFileSync(path.join(root, 'locales', 'en', 'bad.json'), '{}');

    const result = await exportAllPoFiles({ webRoot: root, languages: ['es'] });

    expect(result.status).toBe('failed');
    expect(result.status === 'failed' && result.error).toMatch(/^bad\/es:/);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'good.po'))).toBe(false);
  });

  it('rejects an empty language list before writing anything', async () => {
    const root = buildFixture({ englishNamespaces: { nav: { home: 'Home' } } });

    await expect(exportAllPoFiles({ webRoot: root, languages: [] })).rejects.toThrow(
      /Language list is empty/,
    );
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  });

  it('rejects an invalid language in the list before writing anything', async () => {
    const root = buildFixture({ englishNamespaces: { nav: { home: 'Home' } } });

    await expect(
      exportAllPoFiles({ webRoot: root, languages: ['not_a_lang_code!'] }),
    ).rejects.toThrow(/Invalid language code/);
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  });

  it('throws when there are no English namespace files to export', async () => {
    const root = mkTempRoot();
    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });

    await expect(exportAllPoFiles({ webRoot: root, languages: ['es'] })).rejects.toThrow(
      /No English namespace files/,
    );
  });

  it('fails rather than reporting success when a discovered namespace file is a broken symlink', async () => {
    const root = mkTempRoot();
    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
    fs.writeFileSync(path.join(root, 'locales', 'en', 'good.json'), JSON.stringify({ a: 'A' }));
    fs.symlinkSync(
      path.join(root, 'locales', 'en', 'does-not-exist.json'),
      path.join(root, 'locales', 'en', 'broken.json'),
    );

    const result = await exportAllPoFiles({ webRoot: root, languages: ['es'] });

    expect(result.status).toBe('failed');
    expect(result.status === 'failed' && result.error).toMatch(/^broken\/es:/);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'good.po'))).toBe(false);
  });

  it('rejects an invalid namespace discovered on disk before writing anything', async () => {
    const root = mkTempRoot();
    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
    fs.writeFileSync(path.join(root, 'locales', 'en', 'good.json'), JSON.stringify({ a: 'A' }));
    fs.writeFileSync(path.join(root, 'locales', 'en', 'bad.name.json'), JSON.stringify({ a: 'A' }));

    await expect(exportAllPoFiles({ webRoot: root, languages: ['es'] })).rejects.toThrow(
      /Invalid namespace/,
    );
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  });

  it('defaults to the canonical LANGUAGES list when no override is given', async () => {
    const root = buildFixture({ englishNamespaces: { nav: { home: 'Home' } } });

    await exportAllPoFiles({ webRoot: root });

    expect(fs.readdirSync(path.join(root, 'po-files')).sort()).toEqual([
      'es',
      'fr',
      'ja',
      'ko',
      'zh-cn',
    ]);
  });
});

describe('module import safety', () => {
  it('does not execute CLI behavior merely by importing the module', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      vi.resetModules();
      await vi.importActual('./i18n-to-po');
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
  const realScriptPath = path.join(__dirname, 'i18n-to-po.ts');

  const SIBLING_MODULES = [
    'i18n-to-po.ts',
    'validate-po-output.ts',
    'check-pending-translations.ts',
    'languages.ts',
    'i18next-conv.d.ts',
  ];

  function runCli(args: string[], cwd: string = webDir, scriptPath: string = realScriptPath) {
    const result = spawnSync(tsNodeBin, ['-T', '--project', tsconfigPath, scriptPath, ...args], {
      cwd,
      env: { ...process.env, NODE_OPTIONS: '--no-experimental-require-module' },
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

  function makeCliFixture({ englishCatalog }: { englishCatalog?: Record<string, string> } = {}) {
    const root = mkTempRoot();
    const scriptsDir = path.join(root, 'i18n-scripts', 'localization');
    fs.mkdirSync(scriptsDir, { recursive: true });
    for (const name of SIBLING_MODULES) {
      fs.copyFileSync(path.join(__dirname, name), path.join(scriptsDir, name));
    }
    fs.symlinkSync(path.join(webDir, 'node_modules'), path.join(root, 'node_modules'));

    if (englishCatalog) {
      fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
      fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), JSON.stringify(englishCatalog));
    }

    return { root, scriptPath: path.join(scriptsDir, 'i18n-to-po.ts') };
  }

  it('-h/--help prints usage and exits 0', () => {
    const result = runCli(['--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/-l: language/);
  });

  it('fails with a non-zero exit code and an "Invalid arguments" message when invoked with no arguments', () => {
    const { root, scriptPath } = makeCliFixture();

    const result = runCli([], root, scriptPath);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid arguments/);
  });

  it('rejects a path-traversal namespace instead of touching another locale', () => {
    const { root, scriptPath } = makeCliFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(['-f', '../es/ns', '-l', 'es'], root, scriptPath);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid -f/);
  });

  it('rejects a language code containing path separators', () => {
    const { root, scriptPath } = makeCliFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(['-f', 'ns', '-l', '../../etc'], root, scriptPath);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid -l/);
  });

  it('exports a hyphen-prefixed namespace with --files= alongside -f', () => {
    const { root, scriptPath } = makeCliFixture({ englishCatalog: { a: 'A' } });
    const en = path.join(root, 'locales', 'en');
    fs.copyFileSync(path.join(en, 'ns.json'), path.join(en, '-ns.json'));

    const result = runCli(['--files=-ns', '-f', 'ns', '-l', 'es'], root, scriptPath);

    expect(result.status).toBe(0);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es')).sort()).toEqual(['-ns.po', 'ns.po']);
  });

  it.each([
    ['--dry-run'],
    ['--files='],
    ['-f', '-l', 'es'],
    ['unexpected'],
    ['-f'],
    ['--files', '--help'],
    ['--language', 'fr'],
  ])('rejects extra argument %s before writing', (...extra) => {
    const { root, scriptPath } = makeCliFixture({ englishCatalog: { a: 'A' } });
    const result = runCli(['-f', 'ns', '-l', 'es', ...extra], root, scriptPath);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unrecognized argument|requires a value|only once/);
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  });

  it('fails a missing export, preserves its old PO and still exports later files', () => {
    const { root, scriptPath } = makeCliFixture({ englishCatalog: { a: 'A' } });
    const dir = path.join(root, 'po-files', 'es');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'missing.po'), 'old');

    const result = runCli(['-f', 'missing', '-f', 'ns', '-l', 'es'], root, scriptPath);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('missing.json');
    expect(fs.readFileSync(path.join(dir, 'missing.po'), 'utf8')).toBe('old');
    expect(fs.existsSync(path.join(dir, 'ns.po'))).toBe(true);
  });

  it('exports a real PO file end-to-end through the CLI entry point', () => {
    const { root, scriptPath } = makeCliFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(['-f', 'ns', '-l', 'es'], root, scriptPath);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Created po-files\/es\/ns\.po/);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'ns.po'))).toBe(true);
  });

  it('processes every -f file independently: a failure does not prevent a later file from running', () => {
    const { root, scriptPath } = makeCliFixture();
    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
    fs.writeFileSync(path.join(root, 'locales', 'en', 'good.json'), JSON.stringify({ a: 'A' }));
    fs.writeFileSync(path.join(root, 'locales', 'en', 'bad.json'), '{}');

    const result = runCli(['-f', 'bad', '-f', 'good', '-l', 'es'], root, scriptPath);

    expect(result.status).not.toBe(0);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'bad.po'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'good.po'))).toBe(true);
  });
});
