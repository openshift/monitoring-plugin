/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Integration tests for memsource-upload-project.js's run(), in-process against a
// stubbed global fetch - no real network calls, no real credentials. webRoot/
// languagesShPath/localesDir point run() at an isolated fixture instead of the real
// repository (the same override check-pending-translations.js's computePendingReport
// already exposes); --po-dir is always an isolated temp directory.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { po } = require('gettext-parser');

const { run, TEMPLATE_UID } = require('./memsource-upload-project');

const fixtureRoots = [];

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-upload-project-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

// entries: { msgid: msgstr }
function writePoFile(filePath, entries) {
  const translations = { '': {} };
  for (const [msgid, msgstr] of Object.entries(entries)) {
    translations[''][msgid] = { msgid, msgstr: [msgstr] };
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, po.compile({ charset: 'utf-8', headers: {}, translations }));
}

// languages: array of language codes (languages.sh). englishCatalogs: { ns: {key: 'EN'} }.
// poFiles: { lang: { ns: {key: msgstr} } } - only files actually written exist on disk.
// No locales/<lang>/*.json is ever written, so computePendingReport treats every
// language as entirely untranslated - poFiles entries should use '' (empty msgstr) to
// match that and pass validate-po-output.js's completeness check; tests that need a
// deliberate mismatch build poFiles with a different key set instead.
function buildFixture({ languages, englishCatalogs, poFiles }) {
  const root = mkTempRoot();

  const localesDir = path.join(root, 'locales');
  fs.mkdirSync(path.join(localesDir, 'en'), { recursive: true });
  for (const [ns, catalog] of Object.entries(englishCatalogs)) {
    fs.writeFileSync(path.join(localesDir, 'en', `${ns}.json`), JSON.stringify(catalog));
  }

  const languagesShPath = path.join(root, 'languages.sh');
  fs.writeFileSync(
    languagesShPath,
    `export LANGUAGES=( ${languages.map((l) => `'${l}'`).join(' ')} )\n`,
  );

  const poDir = path.join(root, 'po-files');
  for (const [lang, namespaces] of Object.entries(poFiles)) {
    for (const [ns, entries] of Object.entries(namespaces)) {
      writePoFile(path.join(poDir, lang, `${ns}.po`), entries);
    }
  }

  return { webRoot: root, localesDir, languagesShPath, poDir };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `status ${status}`,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function queueFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fetchMock = vi.fn(async (url, options) => {
    calls.push({ url, options });
    const next = queue.shift();
    if (!next) {
      throw new Error(`No more stubbed fetch responses (called for ${url})`);
    }
    return next;
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function emptyProjectListPage() {
  return jsonResponse(200, {
    content: [],
    pageNumber: 0,
    pageSize: 50,
    totalElements: 0,
    totalPages: 0,
  });
}

let originalEnv;

beforeEach(() => {
  originalEnv = { ...process.env };
  process.env.MEMSOURCE_TOKEN = 'test-token';
});

afterEach(() => {
  process.env = originalEnv;
  vi.unstubAllGlobals();
});

describe('memsource-upload-project: validation before any remote call', () => {
  it('rejects, without calling fetch, when a namespace file is entirely missing', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: {}, // es/ns.po never written
    });
    const calls = queueFetch([]);

    // validate-po-output.js's countPoFile throws directly for a missing file (rather
    // than returning an "error" status), and run() does not catch it - it propagates
    // as-is, which is fine as long as it happens before any network call.
    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/does not exist/);
    expect(calls).toHaveLength(0);
  });

  it('rejects, without calling fetch, when a PO file has fewer entries than reported', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A', b: 'B' } },
      poFiles: { es: { ns: { a: 'A es' } } }, // missing "b" entirely - total count mismatch
    });
    const calls = queueFetch([]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/failed validation/);
    expect(calls).toHaveLength(0);
  });
});

describe('memsource-upload-project: duplicate project name', () => {
  it('stops safely and reports the existing project URL, without creating or uploading anything', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'existing-uid', name: 'Proj' }],
        pageNumber: 0,
        pageSize: 50,
        totalElements: 1,
        totalPages: 1,
      }),
    ]);

    let caught;
    try {
      await run({ name: 'Proj', ...fixture });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.message).toMatch(
      /already exists: https:\/\/cloud\.memsource\.com\/web\/project2\/show\/existing-uid/,
    );
    // Recovery must point at inspecting/renaming/deleting the existing project in
    // Memsource, not at retrying with a different name - neither wrapper supports one.
    expect(caught.message).toMatch(/inspect the existing project/i);
    expect(caught.message).toMatch(/rename or delete/i);
    expect(caught.message).toMatch(/neither wrapper script accepts a custom project name/i);
    // Only the lookup call happened - no project creation, no job upload.
    expect(calls).toHaveLength(1);
  });

  it('fails closed, without creating a project, when the project-list response is malformed', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    // Missing "content" entirely - an inconclusive duplicate check, not a clean "no match".
    const calls = queueFetch([jsonResponse(200, { pageNumber: 0, totalPages: 1 })]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/malformed/);
    // Only the lookup attempt happened - no project creation, no job upload.
    expect(calls).toHaveLength(1);
  });
});

describe('memsource-upload-project: templateUid', () => {
  function singleUploadFixture() {
    return buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
  }

  function singleUploadResponses(uid) {
    return [
      emptyProjectListPage(),
      jsonResponse(201, { uid, name: 'Proj' }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-0', filename: 'ns.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-0', importStatus: { status: 'OK' } }),
    ];
  }

  it('creates the project from the default production template when templateUid is omitted', async () => {
    const fixture = singleUploadFixture();
    const calls = queueFetch(singleUploadResponses('proj-prod'));

    const result = await run({ name: 'Proj', ...fixture });

    expect(result.uid).toBe('proj-prod');
    expect(calls[1].url).toBe(
      'https://cloud.memsource.com/web/api2/v2/projects/applyTemplate/TuQURYmH0mjIpOgNMAQXh3',
    );
  });

  it('creates the project from an explicitly supplied test template', async () => {
    const fixture = singleUploadFixture();
    const calls = queueFetch(singleUploadResponses('proj-test'));

    const result = await run({ name: 'Proj', templateUid: 'OautKu5Jcyq0hOLcWUQDU7', ...fixture });

    expect(result.uid).toBe('proj-test');
    expect(calls[1].url).toBe(
      'https://cloud.memsource.com/web/api2/v2/projects/applyTemplate/OautKu5Jcyq0hOLcWUQDU7',
    );
  });
});

describe('memsource-upload-project: successful multi-namespace, multi-language upload', () => {
  it('creates the project and uploads every namespace for every language', async () => {
    const fixture = buildFixture({
      languages: ['es', 'fr'],
      englishCatalogs: { ns1: { a: 'A' }, ns2: { b: 'B' } },
      poFiles: {
        es: { ns1: { a: '' }, ns2: { b: '' } },
        fr: { ns1: { a: '' }, ns2: { b: '' } },
      },
    });

    // run() uploads sequentially, in languages.sh order (es, fr), then namespace order
    // as reported by the pending report (ns1, ns2) - one create + one import poll each.
    const uploads = [
      { filename: 'ns1.po', targetLang: 'es' },
      { filename: 'ns2.po', targetLang: 'es' },
      { filename: 'ns1.po', targetLang: 'fr' },
      { filename: 'ns2.po', targetLang: 'fr' },
    ];

    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      ...uploads.flatMap(({ filename, targetLang }, i) => {
        const uid = `job-${i}`;
        return [
          jsonResponse(201, {
            jobs: [{ uid, filename, targetLang }],
            unsupportedFiles: [],
            warnings: [],
          }),
          jsonResponse(200, { uid, importStatus: { status: 'OK' } }),
        ];
      }),
    ]);

    const result = await run({ name: 'Proj', ...fixture });

    expect(result).toEqual({
      uid: 'proj-1',
      url: 'https://cloud.memsource.com/web/project2/show/proj-1',
      languages: { es: ['ns1', 'ns2'], fr: ['ns1', 'ns2'] },
    });
    // 1 lookup + 1 project creation + (4 uploads * 2 calls each: create + poll).
    expect(calls).toHaveLength(2 + uploads.length * 2);
  });

  it('reports project uid/url, failed language and file when a failure happens partway through, and never uploads the rest', async () => {
    const fixture = buildFixture({
      languages: ['es', 'fr'],
      englishCatalogs: { ns1: { a: 'A' } },
      poFiles: {
        es: { ns1: { a: '' } },
        fr: { ns1: { a: '' } },
      },
    });

    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      // es/ns1 upload fails outright (HTTP 500).
      jsonResponse(500, { message: 'internal error' }),
    ]);

    let caught;
    try {
      await run({ name: 'Proj', ...fixture });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    // Failure attribution: which file/language, which project (uid and url), and the
    // underlying (sanitized) reason - not just a bare "something failed".
    expect(caught.message).toMatch(/es\/ns1\.po/);
    expect(caught.message).toMatch(/proj-1/);
    expect(caught.message).toMatch(/https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-1/);
    expect(caught.message).toMatch(/Memsource API POST/);
    // Never reached the fr/ns1 upload - and nothing was retried or deleted.
    expect(calls).toHaveLength(3);
  });

  it('fails when the API reports the import as an asynchronous failure', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns1: { a: 'A' } },
      poFiles: { es: { ns1: { a: '' } } },
    });

    queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-0', filename: 'ns1.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-0', importStatus: { status: 'ERROR', errorMessage: 'bad' } }),
    ]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(
      /Import failed for job job-0: bad/,
    );
  });

  it('fails when a partial upload is reported via unsupportedFiles', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns1: { a: 'A' } },
      poFiles: { es: { ns1: { a: '' } } },
    });

    queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      jsonResponse(201, {
        jobs: [],
        unsupportedFiles: ['ns1.po'],
        warnings: [],
      }),
    ]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/unsupported file/);
  });
});

describe('memsource-upload-project.js: TEMPLATE_UID export', () => {
  it('exports the template uid so other scripts have a single source of truth', () => {
    expect(TEMPLATE_UID).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('memsource-upload-project.js: MEMSOURCE_IMPORT_TIMEOUT_MS validation', () => {
  it('fails fast on an invalid override before making any network request', async () => {
    process.env.MEMSOURCE_IMPORT_TIMEOUT_MS = 'not-a-number';
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(
      /MEMSOURCE_IMPORT_TIMEOUT_MS must be a positive integer/,
    );
    expect(calls).toHaveLength(0);
  });
});
