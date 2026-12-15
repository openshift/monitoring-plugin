/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { po } = require('gettext-parser');
const { i18nextToPo } = require('i18next-conv');
const {
  countPoFile,
  isKnownZhCnDiscrepancy,
  classifyNamespace,
  validatePoOutput,
} = require('./validate-po-output');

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

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, po.compile({ charset: 'utf-8', headers: {}, translations }));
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

// Documents the real i18next-conv/gettext-converter behavior this module's 1:1
// key-to-entry assumption relies on: i18nextToPo only merges multiple JSON keys into
// one PO entry for *old-format* numbered-plural keys ("_plural" or a trailing "_<N>"),
// which none of this repo's real catalogs currently use (they use "_one"/"_other",
// which is only collapsed when the caller passes `compatibilityJSON: 'v4'` -
// i18n-to-po.js does not). So for real repo content the mapping is 1:1, but it is not
// 1:1 unconditionally - this is exactly why classifyNamespace independently verifies
// the total entry count instead of assuming it.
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

describe('isKnownZhCnDiscrepancy', () => {
  it('matches the exact known zh-cn signature: entire catalog blank', () => {
    const poResult = { total: 966, untranslated: 966 };
    const reported = { pending: 672, totalKeys: 966 };

    expect(isKnownZhCnDiscrepancy('zh-cn', poResult, reported)).toBe(true);
  });

  it('does not match once the counts agree (i.e. after the bug is fixed)', () => {
    const poResult = { total: 966, untranslated: 672 };
    const reported = { pending: 672, totalKeys: 966 };

    expect(isKnownZhCnDiscrepancy('zh-cn', poResult, reported)).toBe(false);
  });

  it('does not match a partial/different zh-cn mismatch', () => {
    const poResult = { total: 966, untranslated: 700 };
    const reported = { pending: 672, totalKeys: 966 };

    expect(isKnownZhCnDiscrepancy('zh-cn', poResult, reported)).toBe(false);
  });

  it('does not match any other language, even with the same blank-catalog signature', () => {
    const poResult = { total: 966, untranslated: 966 };
    const reported = { pending: 672, totalKeys: 966 };

    expect(isKnownZhCnDiscrepancy('fr', poResult, reported)).toBe(false);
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

  it('returns error on a total-count mismatch even for zh-cn (not masked as the known bug)', () => {
    const result = classifyNamespace(
      'zh-cn',
      { total: 900, untranslated: 900 },
      { pending: 672, totalKeys: 966 },
    );

    expect(result.status).toBe('error');
    expect(result.message).toMatch(/Unexpected total entry count/);
  });

  it('returns known-bug for the exact zh-cn signature, with an explanatory message', () => {
    const result = classifyNamespace(
      'zh-cn',
      { total: 966, untranslated: 966 },
      { pending: 672, totalKeys: 966 },
    );

    expect(result.status).toBe('known-bug');
    expect(result.message).toMatch(/KNOWN BUG/);
  });

  it('returns error for an unexpected mismatch on a non-zh-cn language', () => {
    const result = classifyNamespace(
      'fr',
      { total: 10, untranslated: 5 },
      { pending: 3, totalKeys: 10 },
    );

    expect(result.status).toBe('error');
    expect(result.message).toMatch(/Unexpected mismatch/);
  });

  it('returns error for a zh-cn mismatch that does not match the known signature', () => {
    const result = classifyNamespace(
      'zh-cn',
      { total: 966, untranslated: 700 },
      { pending: 672, totalKeys: 966 },
    );

    expect(result.status).toBe('error');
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

  it('flags the known zh-cn discrepancy without failing overall validation', () => {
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

    expect(result.ok).toBe(true);
    expect(result.languages['zh-cn'].status).toBe('known-bug');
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
