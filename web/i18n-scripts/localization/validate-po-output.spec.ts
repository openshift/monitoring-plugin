import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { po } from 'gettext-parser';
import { i18nextToPo } from 'i18next-conv';
import {
  assertValidPendingReport,
  classifyNamespace,
  countPoFile,
  validatePoOutput,
} from './validate-po-output';

const fixtureRoots: string[] = [];

function mkTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-po-output-'));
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

function writePoFile(filePath: string, entries: Record<string, string | string[]>): void {
  const context: Record<string, { msgid: string; msgid_plural?: string; msgstr: string[] }> = {};

  for (const [msgid, value] of Object.entries(entries)) {
    const isPlural = Array.isArray(value);
    context[msgid] = {
      msgid,
      ...(isPlural ? { msgid_plural: `${msgid}_plural` } : {}),
      msgstr: isPlural ? value : [value],
    };
  }

  const headers = { 'plural-forms': 'nplurals=2; plural=(n != 1);' };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    po.compile({ charset: 'utf-8', headers, translations: { '': context } }),
  );
}

describe('countPoFile', () => {
  it('counts translated and untranslated entries', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'es.po');
    writePoFile(file, { a: 'A es', b: '', c: 'C es' });

    expect(countPoFile(file, po)).toEqual({ total: 3, untranslated: 1 });
  });

  it('treats a plural entry as untranslated only when every form is empty', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'es.po');
    writePoFile(file, { partial: ['', 'translated plural'], empty: ['', ''] });

    expect(countPoFile(file, po)).toEqual({ total: 2, untranslated: 1 });
  });

  it('rejects an entry missing msgstr entirely, but accepts an explicit empty msgstr', () => {
    const root = mkTempRoot();
    const missing = path.join(root, 'missing-msgstr.po');
    fs.writeFileSync(missing, 'msgid ""\nmsgstr ""\n\nmsgid "a"\n');
    expect(() => countPoFile(missing, po)).toThrow(/not valid PO content/);

    const empty = path.join(root, 'empty-msgstr.po');
    fs.writeFileSync(empty, 'msgid ""\nmsgstr ""\n\nmsgid "a"\nmsgstr ""\n');
    expect(countPoFile(empty, po)).toEqual({ total: 1, untranslated: 1 });
  });

  it('throws when the PO file does not exist', () => {
    const root = mkTempRoot();
    expect(() => countPoFile(path.join(root, 'missing.po'), po)).toThrow(/does not exist/);
  });

  it('throws when the PO file is empty', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'empty.po');
    fs.writeFileSync(file, '');

    expect(() => countPoFile(file, po)).toThrow(/is empty/);
  });

  it('throws when the PO file is not valid PO content', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'corrupt.po');
    fs.writeFileSync(file, 'this is not a po file at all @#$%^&*');

    expect(() => countPoFile(file, po)).toThrow(/not valid PO content/);
  });

  it('throws when the PO file has no translatable entries', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'blank.po');
    writePoFile(file, {});

    expect(() => countPoFile(file, po)).toThrow(/no translatable entries/);
  });
});

describe('i18next-conv JSON-key-to-PO-entry semantics (for the 1:1 assumption above)', () => {
  it('does NOT collapse "_one"/"_other" keys (the real catalogs use this format)', async () => {
    const json = { item_one: 'one item', item_other: '{{count}} items' };
    const result = await i18nextToPo('es', Buffer.from(JSON.stringify(json)), {
      language: 'es',
      foldLength: 0,
      ctxSeparator: '~',
    });
    const parsed = po.parse(result);
    const keys = Object.keys(parsed.translations[''] ?? {}).filter((k) => k !== '');

    expect(keys.length).toBe(2);
  });

  it('DOES collapse old-format "_<digit>" numbered-plural keys into one PO entry', async () => {
    const json = { item_0: 'no items', item_1: 'one item', item_2: 'many items' };
    const result = await i18nextToPo('es', Buffer.from(JSON.stringify(json)), {
      language: 'es',
      foldLength: 0,
      ctxSeparator: '~',
    });
    const parsed = po.parse(result);
    const keys = Object.keys(parsed.translations[''] ?? {}).filter((k) => k !== '');

    expect(keys.length).toBe(1);
  });
});

describe('classifyNamespace', () => {
  it('returns ok when both total and untranslated counts match', () => {
    expect(
      classifyNamespace('es', { total: 10, untranslated: 3 }, { pending: 3, totalKeys: 10 }),
    ).toEqual({ status: 'ok' });
  });

  it('returns error on a total-count mismatch, even if untranslated counts coincidentally agree', () => {
    const result = classifyNamespace(
      'es',
      { total: 8, untranslated: 3 },
      { pending: 3, totalKeys: 10 },
    );

    expect(result.status).toBe('error');
    expect(result.status === 'error' && result.message).toMatch(/Unexpected total entry count/);
  });

  it('returns error for any untranslated-count mismatch, with no special-cased language', () => {
    const result = classifyNamespace(
      'fr',
      { total: 10, untranslated: 5 },
      { pending: 3, totalKeys: 10 },
    );

    expect(result.status).toBe('error');
    expect(result.status === 'error' && result.message).toMatch(/Unexpected mismatch/);
  });
});

describe('assertValidPendingReport', () => {
  it('accepts a well-formed report', () => {
    const report = {
      languages: { es: { namespaces: { ns: { totalKeys: 2, pending: 1 } } } },
    };
    expect(() => assertValidPendingReport(report)).not.toThrow();
  });

  it('rejects a report with zero languages - nothing would be checked', () => {
    expect(() => assertValidPendingReport({ languages: {} })).toThrow(/no entries/);
  });

  it('rejects "languages" given as an array instead of an object', () => {
    expect(() => assertValidPendingReport({ languages: [] })).toThrow(/expected an object/);
  });

  it('rejects a language with zero namespaces - nothing would be checked for it', () => {
    const report = { languages: { es: { namespaces: {} } } };
    expect(() => assertValidPendingReport(report)).toThrow(/has no namespaces/);
  });

  it('ignores fields outside what this module reads, such as a nonsensical totalPending', () => {
    const report = {
      languages: { es: { namespaces: { ns: { totalKeys: 1, pending: 0 } } } },
      totalPending: -1,
    };
    expect(() => assertValidPendingReport(report)).not.toThrow();
  });

  it('rejects a non-object top-level value', () => {
    expect(() => assertValidPendingReport(null)).toThrow(/expected an object/);
    expect(() => assertValidPendingReport('{}')).toThrow(/expected an object/);
  });

  it('rejects an invalid language code', () => {
    const report = {
      languages: { 'not a lang!': { namespaces: { ns: { totalKeys: 1, pending: 0 } } } },
    };
    expect(() => assertValidPendingReport(report)).toThrow(/invalid language code/);
  });

  it('rejects an invalid namespace name', () => {
    const report = {
      languages: { es: { namespaces: { 'bad/ns': { totalKeys: 1, pending: 0 } } } },
    };
    expect(() => assertValidPendingReport(report)).toThrow(/invalid namespace/);
  });

  it('rejects non-integer or negative totalKeys/pending', () => {
    const base = { languages: { es: { namespaces: { ns: { totalKeys: 1, pending: 0 } } } } };

    expect(() =>
      assertValidPendingReport({
        languages: { es: { namespaces: { ns: { totalKeys: 1.5, pending: 0 } } } },
      }),
    ).toThrow(/non-negative integer/);
    expect(() =>
      assertValidPendingReport({
        languages: { es: { namespaces: { ns: { totalKeys: -1, pending: 0 } } } },
      }),
    ).toThrow(/non-negative integer/);
    expect(() => assertValidPendingReport(base)).not.toThrow();
  });

  it('rejects pending greater than totalKeys', () => {
    const report = { languages: { es: { namespaces: { ns: { totalKeys: 1, pending: 2 } } } } };
    expect(() => assertValidPendingReport(report)).toThrow(/greater/);
  });
});

describe('validatePoOutput', () => {
  it('rejects a report with zero languages before reading PO files', async () => {
    const root = mkTempRoot();

    await expect(
      validatePoOutput({
        poFilesDir: path.join(root, 'po-files'),
        pendingReport: { languages: {} },
      }),
    ).rejects.toThrow(/no entries/);
  });

  it('rejects "languages" given as an array before reading PO files', async () => {
    const root = mkTempRoot();

    await expect(
      validatePoOutput({
        poFilesDir: path.join(root, 'po-files'),
        pendingReport: { languages: [] },
      }),
    ).rejects.toThrow(/expected an object/);
  });

  it('rejects a language with zero namespaces before reading PO files', async () => {
    const root = mkTempRoot();

    await expect(
      validatePoOutput({
        poFilesDir: path.join(root, 'po-files'),
        pendingReport: { languages: { es: { namespaces: {} } } },
      }),
    ).rejects.toThrow(/has no namespaces/);
  });

  it('reports ok for every language/namespace when all counts match', async () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'es', 'ns.po'), { a: 'A es', b: '' });
    writePoFile(path.join(root, 'po-files', 'fr', 'ns.po'), { a: 'A fr', b: 'B fr' });

    const pendingReport = {
      languages: {
        es: {
          namespaces: { ns: { pending: 1, totalKeys: 2, missing: 1, empty: 0, stale: 0 } },
          localeDir: 'es',
          totalKeys: 2,
          missing: 1,
          empty: 0,
          stale: 0,
          pending: 1,
          translationRequired: true,
        },
        fr: {
          namespaces: { ns: { pending: 0, totalKeys: 2, missing: 0, empty: 0, stale: 0 } },
          localeDir: 'fr',
          totalKeys: 2,
          missing: 0,
          empty: 0,
          stale: 0,
          pending: 0,
          translationRequired: false,
        },
      },
      totalPending: 1,
      translationRequired: true,
    };

    const result = await validatePoOutput({
      poFilesDir: path.join(root, 'po-files'),
      pendingReport,
    });

    expect(result.ok).toBe(true);
    expect(result.languages.es?.status).toBe('ok');
    expect(result.languages.fr?.status).toBe('ok');
  });

  it('fails any language on a mismatch, with no special-cased language code', async () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'es', 'ns.po'), { a: 'A es', b: 'B es' });
    writePoFile(path.join(root, 'po-files', 'zh-cn', 'ns.po'), { a: '', b: '' });

    const pendingReport = {
      languages: {
        es: {
          namespaces: { ns: { pending: 0, totalKeys: 2, missing: 0, empty: 0, stale: 0 } },
          localeDir: 'es',
          totalKeys: 2,
          missing: 0,
          empty: 0,
          stale: 0,
          pending: 0,
          translationRequired: false,
        },
        'zh-cn': {
          namespaces: { ns: { pending: 1, totalKeys: 2, missing: 1, empty: 0, stale: 0 } },
          localeDir: 'zh',
          totalKeys: 2,
          missing: 1,
          empty: 0,
          stale: 0,
          pending: 1,
          translationRequired: true,
        },
      },
      totalPending: 1,
      translationRequired: true,
    };

    const result = await validatePoOutput({
      poFilesDir: path.join(root, 'po-files'),
      pendingReport,
    });

    expect(result.ok).toBe(false);
    expect(result.languages.es?.status).toBe('ok');
    expect(result.languages['zh-cn']?.status).toBe('error');
  });

  it('fails overall validation on an unexpected mismatch', async () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'fr', 'ns.po'), { a: '', b: 'B fr' });

    const pendingReport = {
      languages: {
        fr: {
          namespaces: { ns: { pending: 0, totalKeys: 2, missing: 0, empty: 0, stale: 0 } },
          localeDir: 'fr',
          totalKeys: 2,
          missing: 0,
          empty: 0,
          stale: 0,
          pending: 0,
          translationRequired: false,
        },
      },
      totalPending: 0,
      translationRequired: false,
    };

    const result = await validatePoOutput({
      poFilesDir: path.join(root, 'po-files'),
      pendingReport,
    });

    expect(result.ok).toBe(false);
    expect(result.languages.fr?.status).toBe('error');
  });

  it('fails the language if one namespace fails', async () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'fr', 'good.po'), { a: 'A fr', b: '' });
    writePoFile(path.join(root, 'po-files', 'fr', 'bad.po'), { a: 'A fr' });

    const pendingReport = {
      languages: {
        fr: {
          namespaces: {
            good: { pending: 1, totalKeys: 2, missing: 0, empty: 1, stale: 0 },
            bad: { pending: 0, totalKeys: 2, missing: 0, empty: 0, stale: 0 },
          },
          localeDir: 'fr',
          totalKeys: 4,
          missing: 0,
          empty: 1,
          stale: 0,
          pending: 1,
          translationRequired: true,
        },
      },
      totalPending: 1,
      translationRequired: true,
    };

    const result = await validatePoOutput({
      poFilesDir: path.join(root, 'po-files'),
      pendingReport,
    });

    expect(result.ok).toBe(false);
    expect(result.languages.fr?.status).toBe('error');
    expect(result.languages.fr?.namespaces.good?.status).toBe('ok');
    expect(result.languages.fr?.namespaces.bad?.status).toBe('error');
  });

  it('keeps "__proto__" as its own namespace', async () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'fr', '__proto__.po'), { a: '' });
    writePoFile(path.join(root, 'po-files', 'fr', 'nav.po'), { home: 'Accueil' });

    const namespaces = {
      nav: { pending: 0, totalKeys: 1, missing: 0, empty: 0, stale: 0 },
      ['__proto__']: { pending: 1, totalKeys: 1, missing: 1, empty: 0, stale: 0 },
    };
    const pendingReport = {
      languages: {
        fr: {
          namespaces,
          localeDir: 'fr',
          totalKeys: 2,
          missing: 1,
          empty: 0,
          stale: 0,
          pending: 1,
          translationRequired: true,
        },
      },
      totalPending: 1,
      translationRequired: true,
    };

    const result = await validatePoOutput({
      poFilesDir: path.join(root, 'po-files'),
      pendingReport,
    });

    expect(result.ok).toBe(true);
    expect(Object.keys(result.languages.fr?.namespaces ?? {}).sort()).toEqual(['__proto__', 'nav']);
    expect(result.languages.fr?.namespaces.__proto__?.status).toBe('ok');

    const roundTripped = JSON.parse(JSON.stringify(result));
    expect(Object.keys(roundTripped.languages.fr.namespaces).sort()).toEqual(['__proto__', 'nav']);
  });

  it('throws (hard failure) when an expected PO file is missing entirely', async () => {
    const root = mkTempRoot();
    const pendingReport = {
      languages: {
        es: {
          namespaces: { ns: { pending: 1, totalKeys: 2, missing: 1, empty: 0, stale: 0 } },
          localeDir: 'es',
          totalKeys: 2,
          missing: 1,
          empty: 0,
          stale: 0,
          pending: 1,
          translationRequired: true,
        },
      },
      totalPending: 1,
      translationRequired: true,
    };

    await expect(
      validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport }),
    ).rejects.toThrow(/does not exist/);
  });
});

const CLI_TIMEOUT_MS = 30_000;

describe('CLI', { timeout: CLI_TIMEOUT_MS + 5_000 }, () => {
  const webDir = path.join(__dirname, '..', '..');
  const tsNodeBin = path.join(webDir, 'node_modules', '.bin', 'ts-node');
  const tsconfigPath = path.join(__dirname, 'tsconfig.json');
  const scriptPath = path.join(__dirname, 'validate-po-output.ts');

  function runCli(args: string[]) {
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

  it('-h/--help prints usage and exits 0', () => {
    const result = runCli(['--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/--report <path>/);
  });

  it('fails when --report or --po-dir is missing', () => {
    const result = runCli(['--report', '/tmp/does-not-matter.json']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--report and --po-dir are both required/);
  });

  it('exits 0 and prints an ok table for a valid report with matching PO files', () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'es', 'ns.po'), { a: 'A es', b: '' });
    const report = {
      languages: { es: { namespaces: { ns: { totalKeys: 2, pending: 1 } } } },
    };
    const reportPath = path.join(root, 'report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report));

    const result = runCli(['--report', reportPath, '--po-dir', path.join(root, 'po-files')]);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/ok/);
  });

  it('fails on malformed JSON in the report file', () => {
    const root = mkTempRoot();
    const reportPath = path.join(root, 'report.json');
    fs.writeFileSync(reportPath, 'not valid json');

    const result = runCli(['--report', reportPath, '--po-dir', path.join(root, 'po-files')]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/validate-po-output failed/);
  });

  it('fails on a report with zero languages (nothing to validate)', () => {
    const root = mkTempRoot();
    const reportPath = path.join(root, 'report.json');
    fs.writeFileSync(reportPath, JSON.stringify({ languages: {} }));

    const result = runCli(['--report', reportPath, '--po-dir', path.join(root, 'po-files')]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/no entries/);
  });

  it('fails when the report references a PO file that does not exist', () => {
    const root = mkTempRoot();
    const report = {
      languages: { es: { namespaces: { ns: { totalKeys: 2, pending: 1 } } } },
    };
    const reportPath = path.join(root, 'report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report));

    const result = runCli(['--report', reportPath, '--po-dir', path.join(root, 'po-files')]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/does not exist/);
  });

  it('exits non-zero and prints the mismatch when PO counts disagree with the report', () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'es', 'ns.po'), { a: 'A es', b: 'B es' });
    const report = {
      languages: { es: { namespaces: { ns: { totalKeys: 2, pending: 1 } } } },
    };
    const reportPath = path.join(root, 'report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report));

    const result = runCli(['--report', reportPath, '--po-dir', path.join(root, 'po-files')]);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toMatch(/error/);
    expect(result.stdout).toMatch(/Unexpected mismatch/);
  });
});
