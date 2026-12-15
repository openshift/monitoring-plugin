/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Regression tests for the zh-cn -> zh locale directory fix in i18n-to-po.js. Runs the
// real script as a subprocess against an isolated fixture (never the real repo), since
// i18n-to-po.js has no module exports and executes its CLI logic as soon as it's
// required.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { po } = require('gettext-parser');

const SCRIPT_PATH = path.join(__dirname, 'i18n-to-po.js');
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
