/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Regression tests for the zh-cn -> zh locale directory fix in i18n-to-po.js. Runs the
// real script as a subprocess against an isolated fixture (never the real repo), since
// i18n-to-po.js has no module exports and executes its CLI logic as soon as it's
// required.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { po } = require('gettext-parser');

const SCRIPT_PATH = path.join(__dirname, 'i18n-to-po.js');
const VALIDATE_SCRIPT_PATH = path.join(__dirname, 'validate-po-output.js');
const CHECK_PENDING_SCRIPT_PATH = path.join(__dirname, 'check-pending-translations.js');
const EXPORT_POS_SCRIPT_PATH = path.join(__dirname, 'export-pos.sh');
const REAL_NODE_MODULES = path.join(__dirname, '..', 'node_modules');

const fixtureRoots = [];

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-to-po-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

function buildFixture({ englishCatalog, localeDir, existingCatalog }) {
  const root = mkTempRoot();

  fs.mkdirSync(path.join(root, 'i18n-scripts'), { recursive: true });
  fs.copyFileSync(SCRIPT_PATH, path.join(root, 'i18n-scripts', 'i18n-to-po.js'));
  fs.copyFileSync(VALIDATE_SCRIPT_PATH, path.join(root, 'i18n-scripts', 'validate-po-output.js'));
  fs.copyFileSync(
    CHECK_PENDING_SCRIPT_PATH,
    path.join(root, 'i18n-scripts', 'check-pending-translations.js'),
  );
  fs.symlinkSync(REAL_NODE_MODULES, path.join(root, 'node_modules'));

  fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
  fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), JSON.stringify(englishCatalog));

  if (localeDir) {
    fs.mkdirSync(path.join(root, 'locales', localeDir), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'locales', localeDir, 'ns.json'),
      JSON.stringify(existingCatalog),
    );
  }

  return root;
}

function runExport(root, language) {
  execFileSync('node', ['i18n-scripts/i18n-to-po.js', '-f', 'ns', '-l', language], {
    cwd: root,
  });
  const poPath = path.join(root, 'po-files', language, 'ns.po');
  return po.parse(fs.readFileSync(poPath));
}

function runCli(root, args) {
  return spawnSync('node', ['i18n-scripts/i18n-to-po.js', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
}

describe('i18n-to-po.js: consolidateWithExistingTranslations locale directory mapping', () => {
  it('picks up existing translations from locales/zh/ when exporting for zh-cn', () => {
    const root = buildFixture({
      englishCatalog: { a: 'A', b: 'B' },
      localeDir: 'zh',
      existingCatalog: { a: 'A zh' },
    });

    const parsed = runExport(root, 'zh-cn');

    expect(parsed.translations[''].a.msgstr).toEqual(['A zh']);
    expect(parsed.translations[''].b.msgstr).toEqual(['']);
    // Output still goes to po-files/zh-cn/, matching the Memsource target language code.
    expect(fs.existsSync(path.join(root, 'po-files', 'zh-cn', 'ns.po'))).toBe(true);
  });

  it('still works for languages whose locale directory matches the language code', () => {
    const root = buildFixture({
      englishCatalog: { a: 'A', b: 'B' },
      localeDir: 'es',
      existingCatalog: { a: 'A es' },
    });

    const parsed = runExport(root, 'es');

    expect(parsed.translations[''].a.msgstr).toEqual(['A es']);
    expect(parsed.translations[''].b.msgstr).toEqual(['']);
  });

  it('exports an entirely blank catalog for zh-cn when no locales/zh/ directory exists', () => {
    const root = buildFixture({ englishCatalog: { a: 'A', b: 'B' } });

    const parsed = runExport(root, 'zh-cn');

    expect(parsed.translations[''].a.msgstr).toEqual(['']);
    expect(parsed.translations[''].b.msgstr).toEqual(['']);
  });
});

describe('i18n-to-po.js: exit-code propagation and per-file validation', () => {
  it('fails with a non-zero exit code and removes the invalid output when the catalog has no translatable entries', () => {
    const root = buildFixture({ englishCatalog: {} });

    const result = runCli(root, ['-f', 'ns', '-l', 'es']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Failed to processFile ns/);
    expect(result.stderr).toMatch(/no translatable entries/);
    expect(result.stdout).not.toMatch(/Created po-files/);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'ns.po'))).toBe(false);
  });

  it('fails with a non-zero exit code when no -f is given', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(root, ['-l', 'es']);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid arguments/);
  });

  it('fails with a non-zero exit code when no -l is given', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(root, ['-f', 'ns']);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid arguments/);
  });

  it('rejects a path-traversal namespace instead of overwriting/deleting another locale', () => {
    const root = buildFixture({
      englishCatalog: { a: 'A' },
      localeDir: 'es',
      existingCatalog: { a: 'A real translation' },
    });

    const result = runCli(root, ['-f', '../es/ns', '-l', 'es']);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid -f/);
    expect(fs.readFileSync(path.join(root, 'locales', 'es', 'ns.json'), 'utf8')).toContain(
      'A real translation',
    );
  });

  it('rejects a language code containing path separators', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(root, ['-f', 'ns', '-l', '../../etc']);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid -l/);
  });

  it('fails with a non-zero exit code when invoked with no arguments at all', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const result = runCli(root, []);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/Invalid arguments/);
  });

  it("removes a failed file's own output without touching an unrelated pre-existing PO file", () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });
    // A leftover PO file from some earlier, unrelated run - must survive this failure.
    fs.mkdirSync(path.join(root, 'po-files', 'es'), { recursive: true });
    fs.writeFileSync(path.join(root, 'po-files', 'es', 'other.po'), 'SENTINEL CONTENT');
    fs.writeFileSync(path.join(root, 'locales', 'en', 'bad.json'), '{}');

    const result = runCli(root, ['-f', 'bad', '-l', 'es']);

    expect(result.status).not.toBe(0);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'bad.po'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'po-files', 'es', 'other.po'), 'utf8')).toBe(
      'SENTINEL CONTENT',
    );
  });

  it('leaves no invalid output, and no temp artifacts, when there is no pre-existing destination', () => {
    const root = buildFixture({ englishCatalog: {} });

    const result = runCli(root, ['-f', 'ns', '-l', 'es']);

    expect(result.status).not.toBe(0);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual([]);
  });
});

describe('i18n-to-po.js: atomic PO file replacement', () => {
  it('replaces an existing PO file when conversion succeeds, leaving no temp artifacts', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const first = runCli(root, ['-f', 'ns', '-l', 'es']);
    expect(first.status).toBe(0);
    const firstContent = fs.readFileSync(path.join(root, 'po-files', 'es', 'ns.po'), 'utf8');

    fs.writeFileSync(
      path.join(root, 'locales', 'en', 'ns.json'),
      JSON.stringify({ a: 'A', c: 'C' }),
    );
    const second = runCli(root, ['-f', 'ns', '-l', 'es']);
    expect(second.status).toBe(0);

    const secondContent = fs.readFileSync(path.join(root, 'po-files', 'es', 'ns.po'), 'utf8');
    expect(secondContent).not.toEqual(firstContent);
    expect(secondContent).toMatch(/msgid "c"/);
    // Only the final PO file remains - the temp file used during the atomic rename is gone.
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it('preserves an existing valid PO file byte-for-byte when the next run fails validation', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const first = runCli(root, ['-f', 'ns', '-l', 'es']);
    expect(first.status).toBe(0);
    const poPath = path.join(root, 'po-files', 'es', 'ns.po');
    const originalBytes = fs.readFileSync(poPath);

    fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), '{}');
    const second = runCli(root, ['-f', 'ns', '-l', 'es']);

    expect(second.status).not.toBe(0);
    expect(fs.readFileSync(poPath)).toEqual(originalBytes);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it('does not damage an existing output file when conversion itself fails', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const first = runCli(root, ['-f', 'ns', '-l', 'es']);
    expect(first.status).toBe(0);
    const poPath = path.join(root, 'po-files', 'es', 'ns.po');
    const originalBytes = fs.readFileSync(poPath);

    fs.writeFileSync(path.join(root, 'locales', 'en', 'ns.json'), 'not valid json');
    const second = runCli(root, ['-f', 'ns', '-l', 'es']);

    expect(second.status).not.toBe(0);
    expect(fs.readFileSync(poPath)).toEqual(originalBytes);
    expect(fs.readdirSync(path.join(root, 'po-files', 'es'))).toEqual(['ns.po']);
  });

  it('does not damage an existing output file when writing the temp file fails', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });

    const first = runCli(root, ['-f', 'ns', '-l', 'es']);
    expect(first.status).toBe(0);
    const poDir = path.join(root, 'po-files', 'es');
    const poPath = path.join(poDir, 'ns.po');
    const originalBytes = fs.readFileSync(poPath);

    // Read-only directory: conversion succeeds, but writing the new temp file fails.
    fs.chmodSync(poDir, 0o555);
    try {
      const second = runCli(root, ['-f', 'ns', '-l', 'es']);
      expect(second.status).not.toBe(0);
      expect(fs.readFileSync(poPath)).toEqual(originalBytes);
    } finally {
      fs.chmodSync(poDir, 0o755);
    }
    expect(fs.readdirSync(poDir)).toEqual(['ns.po']);
  });
});

describe('i18n-to-po.js: multiple -f files', () => {
  it('processes every file independently: a failure in one does not prevent, or get masked by, another', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });
    fs.writeFileSync(path.join(root, 'locales', 'en', 'good.json'), JSON.stringify({ a: 'A' }));
    fs.writeFileSync(path.join(root, 'locales', 'en', 'bad.json'), '{}');

    const result = runCli(root, ['-f', 'good', '-f', 'bad', '-l', 'es']);

    expect(result.status).not.toBe(0);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'good.po'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'bad.po'))).toBe(false);
    expect(result.stdout).toMatch(/Created po-files\/es\/good\.po/);
  });

  it('cleans up the temporary consolidation file for every file after the async conversion settles', () => {
    const root = buildFixture({ englishCatalog: { a: 'A' } });
    fs.writeFileSync(path.join(root, 'locales', 'en', 'one.json'), JSON.stringify({ a: 'A' }));
    fs.writeFileSync(path.join(root, 'locales', 'en', 'two.json'), JSON.stringify({ b: 'B' }));

    const result = runCli(root, ['-f', 'one', '-f', 'two', '-l', 'es']);

    expect(result.status).toBe(0);
    expect(fs.existsSync(path.join(root, 'locales', 'tmp', 'one.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'locales', 'tmp', 'two.json'))).toBe(false);
    // Only the two final PO files remain - no leftover ".*.po.tmp-*" atomic-write artifacts.
    expect(fs.readdirSync(path.join(root, 'po-files', 'es')).sort()).toEqual(['one.po', 'two.po']);
  });
});

describe('i18n-to-po.js: failure propagation through export-pos.sh', () => {
  function buildExportPosFixture({ languages, namespaces }) {
    const root = mkTempRoot();

    fs.mkdirSync(path.join(root, 'i18n-scripts'), { recursive: true });
    fs.copyFileSync(SCRIPT_PATH, path.join(root, 'i18n-scripts', 'i18n-to-po.js'));
    fs.copyFileSync(VALIDATE_SCRIPT_PATH, path.join(root, 'i18n-scripts', 'validate-po-output.js'));
    fs.copyFileSync(
      CHECK_PENDING_SCRIPT_PATH,
      path.join(root, 'i18n-scripts', 'check-pending-translations.js'),
    );
    fs.copyFileSync(EXPORT_POS_SCRIPT_PATH, path.join(root, 'i18n-scripts', 'export-pos.sh'));
    fs.chmodSync(path.join(root, 'i18n-scripts', 'export-pos.sh'), 0o755);
    fs.writeFileSync(
      path.join(root, 'i18n-scripts', 'languages.sh'),
      `export LANGUAGES=( ${languages.map((l) => `'${l}'`).join(' ')} )\n`,
    );
    fs.symlinkSync(REAL_NODE_MODULES, path.join(root, 'node_modules'));

    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
    for (const [ns, catalog] of Object.entries(namespaces)) {
      fs.writeFileSync(path.join(root, 'locales', 'en', `${ns}.json`), JSON.stringify(catalog));
    }

    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'export-pos-fixture',
        scripts: { 'i18n:to-po': 'node ./i18n-scripts/i18n-to-po.js' },
      }),
    );

    return root;
  }

  it('aborts (non-zero exit) via set -e when i18n-to-po.js fails for one namespace', () => {
    const root = buildExportPosFixture({
      languages: ['es'],
      namespaces: { good: { a: 'A' }, bad: {} },
    });

    const result = spawnSync('bash', ['i18n-scripts/export-pos.sh'], {
      cwd: root,
      encoding: 'utf8',
    });

    expect(result.status).not.toBe(0);
  });

  it('succeeds (zero exit) when every namespace converts cleanly', () => {
    const root = buildExportPosFixture({
      languages: ['es', 'fr'],
      namespaces: { good: { a: 'A', b: 'B' } },
    });

    const result = spawnSync('bash', ['i18n-scripts/export-pos.sh'], {
      cwd: root,
      encoding: 'utf8',
    });

    expect(result.status).toBe(0);
    expect(fs.existsSync(path.join(root, 'po-files', 'es', 'good.po'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'po-files', 'fr', 'good.po'))).toBe(true);
  });
});
