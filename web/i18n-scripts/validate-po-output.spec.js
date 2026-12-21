/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { po } = require('gettext-parser');
const { i18nextToPo } = require('i18next-conv');
const { countPoFile, classifyNamespace, validatePoOutput } = require('./validate-po-output');

const fixtureRoots = [];

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-po-output-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

// entries: { msgid: msgstr | [msgstr, ...] (for plural forms, sets msgid_plural too) }
function writePoFile(filePath, entries) {
  const translations = { '': {} };

  for (const [msgid, value] of Object.entries(entries)) {
    const isPlural = Array.isArray(value);
    translations[''][msgid] = {
      msgid,
      ...(isPlural ? { msgid_plural: `${msgid}_plural` } : {}),
      msgstr: isPlural ? value : [value],
    };
  }

  const headers = { 'plural-forms': 'nplurals=2; plural=(n != 1);' };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, po.compile({ charset: 'utf-8', headers, translations }));
}

describe('countPoFile', () => {
  it('counts translated and untranslated entries', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'es.po');
    writePoFile(file, { a: 'A es', b: '', c: 'C es' });

    expect(countPoFile(file)).toEqual({ total: 3, untranslated: 1 });
  });

  it('treats a plural entry as untranslated only when every form is empty', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'es.po');
    writePoFile(file, { partial: ['', 'translated plural'], empty: ['', ''] });

    expect(countPoFile(file)).toEqual({ total: 2, untranslated: 1 });
  });

  it('rejects an entry missing msgstr entirely, but accepts an explicit empty msgstr', () => {
    const root = mkTempRoot();
    const missing = path.join(root, 'missing-msgstr.po');
    fs.writeFileSync(missing, 'msgid ""\nmsgstr ""\n\nmsgid "a"\n');
    expect(() => countPoFile(missing)).toThrow(/not valid PO content/);

    const empty = path.join(root, 'empty-msgstr.po');
    fs.writeFileSync(empty, 'msgid ""\nmsgstr ""\n\nmsgid "a"\nmsgstr ""\n');
    expect(countPoFile(empty)).toEqual({ total: 1, untranslated: 1 });
  });

  it('throws when the PO file does not exist', () => {
    const root = mkTempRoot();
    expect(() => countPoFile(path.join(root, 'missing.po'))).toThrow(/does not exist/);
  });

  it('throws when the PO file is empty', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'empty.po');
    fs.writeFileSync(file, '');

    expect(() => countPoFile(file)).toThrow(/is empty/);
  });

  it('throws when the PO file is not valid PO content', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'corrupt.po');
    fs.writeFileSync(file, 'this is not a po file at all @#$%^&*');

    expect(() => countPoFile(file)).toThrow(/not valid PO content/);
  });

  it('throws when the PO file has no translatable entries', () => {
    const root = mkTempRoot();
    const file = path.join(root, 'blank.po');
    writePoFile(file, {});

    expect(() => countPoFile(file)).toThrow(/no translatable entries/);
  });
});

// Verifies the real converter's behavior behind the 1:1 key-to-entry assumption:
// it only merges keys for old-format numbered plurals, not this repo's "_one"/"_other".
describe('i18next-conv JSON-key-to-PO-entry semantics (for the 1:1 assumption above)', () => {
  it('does NOT collapse "_one"/"_other" keys (the real catalogs use this format)', async () => {
    const json = { item_one: 'one item', item_other: '{{count}} items' };
    const result = await i18nextToPo('es', Buffer.from(JSON.stringify(json)), {
      language: 'es',
      foldLength: 0,
      ctxSeparator: '~',
    });
    const parsed = po.parse(result);
    const keys = Object.keys(parsed.translations['']).filter((k) => k !== '');

    expect(keys.length).toBe(2); // one JSON key in, one PO entry out, no merging
  });

  it('DOES collapse old-format "_<digit>" numbered-plural keys into one PO entry', async () => {
    const json = { item_0: 'no items', item_1: 'one item', item_2: 'many items' };
    const result = await i18nextToPo('es', Buffer.from(JSON.stringify(json)), {
      language: 'es',
      foldLength: 0,
      ctxSeparator: '~',
    });
    const parsed = po.parse(result);
    const keys = Object.keys(parsed.translations['']).filter((k) => k !== '');

    // 3 JSON keys collapsed into 1 PO entry - exactly the scenario classifyNamespace's
    // total-count check exists to catch if it were ever present in a real namespace.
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
    // poResult.untranslated (3) equals reported.pending (3) - without an explicit total
    // check this could be mistaken for "ok" despite 8 PO entries vs. 10 expected keys.
    const result = classifyNamespace(
      'es',
      { total: 8, untranslated: 3 },
      { pending: 3, totalKeys: 10 },
    );

    expect(result.status).toBe('error');
    expect(result.message).toMatch(/Unexpected total entry count/);
  });

  it('returns error for any untranslated-count mismatch, with no special-cased language', () => {
    const result = classifyNamespace(
      'fr',
      { total: 10, untranslated: 5 },
      { pending: 3, totalKeys: 10 },
    );

    expect(result.status).toBe('error');
    expect(result.message).toMatch(/Unexpected mismatch/);
  });
});

describe('validatePoOutput', () => {
  it('reports ok for every language/namespace when all counts match', () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'es', 'ns.po'), { a: 'A es', b: '' });
    writePoFile(path.join(root, 'po-files', 'fr', 'ns.po'), { a: 'A fr', b: 'B fr' });

    const pendingReport = {
      languages: {
        es: { namespaces: { ns: { pending: 1, totalKeys: 2 } } },
        fr: { namespaces: { ns: { pending: 0, totalKeys: 2 } } },
      },
    };

    const result = validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport });

    expect(result.ok).toBe(true);
    expect(result.languages.es.status).toBe('ok');
    expect(result.languages.fr.status).toBe('ok');
  });

  it('fails any language on a mismatch, with no special-cased language code', () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'es', 'ns.po'), { a: 'A es', b: 'B es' });
    writePoFile(path.join(root, 'po-files', 'zh-cn', 'ns.po'), { a: '', b: '' });

    const pendingReport = {
      languages: {
        es: { namespaces: { ns: { pending: 0, totalKeys: 2 } } },
        'zh-cn': { namespaces: { ns: { pending: 1, totalKeys: 2 } } },
      },
    };

    const result = validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport });

    expect(result.ok).toBe(false);
    expect(result.languages.es.status).toBe('ok');
    expect(result.languages['zh-cn'].status).toBe('error');
  });

  it('fails overall validation on an unexpected mismatch', () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'fr', 'ns.po'), { a: '', b: 'B fr' });

    const pendingReport = {
      languages: { fr: { namespaces: { ns: { pending: 0, totalKeys: 2 } } } },
    };

    const result = validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport });

    expect(result.ok).toBe(false);
    expect(result.languages.fr.status).toBe('error');
  });

  it('a single bad namespace fails the whole language, even if another namespace is fine', () => {
    const root = mkTempRoot();
    // "good" namespace matches perfectly; "bad" namespace is missing an entry.
    writePoFile(path.join(root, 'po-files', 'fr', 'good.po'), { a: 'A fr', b: '' });
    writePoFile(path.join(root, 'po-files', 'fr', 'bad.po'), { a: 'A fr' });

    const pendingReport = {
      languages: {
        fr: {
          namespaces: {
            good: { pending: 1, totalKeys: 2 },
            bad: { pending: 0, totalKeys: 2 }, // detection expected 2 keys, PO only has 1
          },
        },
      },
    };

    const result = validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport });

    expect(result.ok).toBe(false);
    expect(result.languages.fr.status).toBe('error');
    expect(result.languages.fr.namespaces.good.status).toBe('ok');
    expect(result.languages.fr.namespaces.bad.status).toBe('error');
  });

  it('keeps a namespace literally named "__proto__" as its own entry, surviving validation', () => {
    const root = mkTempRoot();
    writePoFile(path.join(root, 'po-files', 'fr', '__proto__.po'), { a: '' });
    writePoFile(path.join(root, 'po-files', 'fr', 'nav.po'), { home: 'Accueil' });

    const namespaces = {
      nav: { pending: 0, totalKeys: 1 },
      ['__proto__']: { pending: 1, totalKeys: 1 },
    };
    const pendingReport = { languages: { fr: { namespaces } } };

    const result = validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport });

    expect(result.ok).toBe(true);
    expect(Object.keys(result.languages.fr.namespaces).sort()).toEqual(['__proto__', 'nav']);
    expect(result.languages.fr.namespaces.__proto__.status).toBe('ok');

    const roundTripped = JSON.parse(JSON.stringify(result));
    expect(Object.keys(roundTripped.languages.fr.namespaces).sort()).toEqual(['__proto__', 'nav']);
  });

  it('throws (hard failure) when an expected PO file is missing entirely', () => {
    const root = mkTempRoot();
    // No po-files/es directory created at all.

    const pendingReport = {
      languages: { es: { namespaces: { ns: { pending: 1, totalKeys: 2 } } } },
    };

    expect(() =>
      validatePoOutput({ poFilesDir: path.join(root, 'po-files'), pendingReport }),
    ).toThrow(/does not exist/);
  });
});
