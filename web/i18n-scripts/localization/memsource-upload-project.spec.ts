import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { type GetTextTranslation, po } from 'gettext-parser';
import { run, TEMPLATE_UID, UploadProjectResult } from './memsource-upload-project';

const fsHooks = vi.hoisted(() => ({ beforeOpenSync: undefined as (() => void) | undefined }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const hook = fsHooks.beforeOpenSync;
      fsHooks.beforeOpenSync = undefined;
      hook?.();
      return actual.openSync(...args);
    },
  };
});

import * as fs from 'fs';

const fixtureRoots: string[] = [];

function mkTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-upload-project-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    const root = fixtureRoots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function writePoFile(
  filePath: string,
  entries: Record<string, string>,
  english: Record<string, string>,
): void {
  const context: Record<string, GetTextTranslation> = {};
  for (const [msgid, msgstr] of Object.entries(entries)) {
    const source = english[msgid];
    const entry: GetTextTranslation = { msgid, msgstr: [msgstr] };
    if (source !== undefined && source !== msgid) {
      entry.comments = { extracted: `English: ${JSON.stringify(source)}` };
    }
    context[msgid] = entry;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    po.compile({ charset: 'utf-8', headers: {}, translations: { '': context } }),
  );
}

interface BuildFixtureOptions {
  languages: string[];
  englishCatalogs: Record<string, Record<string, string>>;
  poFiles: Record<string, Record<string, Record<string, string>>>;
  existingTranslations?: Record<string, Record<string, Record<string, string>>>;
}

function buildFixture({
  languages,
  englishCatalogs,
  poFiles,
  existingTranslations = {},
}: BuildFixtureOptions) {
  const root = mkTempRoot();

  const localesDir = path.join(root, 'locales');
  fs.mkdirSync(path.join(localesDir, 'en'), { recursive: true });
  for (const [ns, catalog] of Object.entries(englishCatalogs)) {
    fs.writeFileSync(path.join(localesDir, 'en', `${ns}.json`), JSON.stringify(catalog));
  }

  for (const [lang, namespaces] of Object.entries(existingTranslations)) {
    fs.mkdirSync(path.join(localesDir, lang), { recursive: true });
    for (const [ns, catalog] of Object.entries(namespaces)) {
      fs.writeFileSync(path.join(localesDir, lang, `${ns}.json`), JSON.stringify(catalog));
    }
  }

  const poDir = path.join(root, 'po-files');
  for (const [lang, namespaces] of Object.entries(poFiles)) {
    for (const [ns, entries] of Object.entries(namespaces)) {
      writePoFile(path.join(poDir, lang, `${ns}.po`), entries, englishCatalogs[ns] ?? {});
    }
  }

  return { localesDir, languages, poDir };
}

interface FetchCall {
  url: string;
  options: { method?: string; headers?: Record<string, string>; body?: unknown; redirect?: string };
}

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `status ${status}`,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function queueFetch(
  responses: ReturnType<typeof jsonResponse>[],
  onEachCall?: (callIndex: number) => void,
): FetchCall[] {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  const fetchMock = vi.fn(async (url: string, options: FetchCall['options']) => {
    onEachCall?.(calls.length);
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

function expectUploaded(result: UploadProjectResult) {
  if (result.status !== 'uploaded') {
    throw new Error(`Expected an "uploaded" result, got status "${result.status}"`);
  }
  return result;
}

beforeEach(() => {
  vi.stubEnv('MEMSOURCE_TOKEN', 'test-token');
  vi.stubEnv('MEMSOURCE_USERNAME', undefined);
  vi.stubEnv('MEMSOURCE_PASSWORD', undefined);
  vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('memsource-upload-project: validation before any remote call', () => {
  it('rejects, without calling fetch, when a namespace file is entirely missing', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: {},
    });
    const calls = queueFetch([]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/does not exist/);
    expect(calls).toHaveLength(0);
  });

  it('rejects, without calling fetch, when a PO file has fewer entries than reported', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A', b: 'B' } },
      poFiles: { es: { ns: { a: 'A es' } } },
    });
    const calls = queueFetch([]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/failed validation/);
    expect(calls).toHaveLength(0);
  });

  it('rejects, without calling fetch, an invalid MEMSOURCE_IMPORT_TIMEOUT_MS override', async () => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', 'not-a-number');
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

  it('rejects, without calling fetch, a whitespace-only project name', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([]);

    await expect(run({ name: '   ', ...fixture })).rejects.toThrow(
      /--name must not be empty or whitespace-only/,
    );
    expect(calls).toHaveLength(0);
  });

  it('rejects, without calling fetch, a poDir that does not exist', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([]);

    await expect(
      run({ name: 'Proj', ...fixture, poDir: path.join(fixture.poDir, 'does-not-exist') }),
    ).rejects.toThrow(/does not exist or is not a directory/);
    expect(calls).toHaveLength(0);
  });

  it('rejects, without calling fetch, an unusable templateUid', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([]);

    await expect(run({ name: 'Proj', templateUid: 'bad/uid', ...fixture })).rejects.toThrow(
      /Invalid Memsource template uid/,
    );
    expect(calls).toHaveLength(0);
  });
});

describe('memsource-upload-project: zero and mixed pending translations', () => {
  it('returns a no-op result and makes zero remote calls when nothing is pending', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      existingTranslations: { es: { ns: { a: 'A es' } } },
      poFiles: { es: { ns: { a: 'A es' } } },
    });
    const calls = queueFetch([]);

    const result = await run({ name: 'Proj', ...fixture });

    expect(result).toEqual({ status: 'no-pending-translations' });
    expect(calls).toHaveLength(0);
  });

  it('uploads every namespace for every language, including an already fully-translated one, when any language is pending', async () => {
    const fixture = buildFixture({
      languages: ['es', 'fr'],
      englishCatalogs: { ns: { a: 'A' } },
      existingTranslations: { es: { ns: { a: 'A es' } } }, // es fully translated
      poFiles: {
        es: { ns: { a: 'A es' } },
        fr: { ns: { a: '' } }, // fr still pending
      },
    });
    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-0', filename: 'ns.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-0', importStatus: { status: 'OK' } }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-1', filename: 'ns.po', targetLang: 'fr' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'OK' } }),
    ]);

    const result = expectUploaded(await run({ name: 'Proj', ...fixture }));

    expect(result.languages).toEqual({ es: ['ns'], fr: ['ns'] });
    expect(calls).toHaveLength(6);
  });
});

describe('memsource-upload-project: unexpected/stale files', () => {
  it.each([
    { change: 'key', english: { Close: 'Close' } },
    { change: 'source', english: { Open: 'Open this dashboard' } },
  ])('rejects a stale $change with matching counts before login', async ({ english }) => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { Open: 'Open' } },
      poFiles: { es: { ns: { Open: '' } } },
    });
    fs.writeFileSync(path.join(fixture.localesDir, 'en', 'ns.json'), JSON.stringify(english));
    const calls = queueFetch([]);
    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/Stale PO content/);
    expect(calls).toHaveLength(0);
  });

  it('rejects stale translations with unchanged pending counts before login', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { Open: 'Open', Close: 'Close' } },
      existingTranslations: { es: { ns: { Open: 'Abrir' } } },
      poFiles: { es: { ns: { Open: 'Anterior', Close: '' } } },
    });
    const calls = queueFetch([]);
    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/Stale PO content/);
    expect(calls).toHaveLength(0);
  });

  it('never reads or uploads a PO file for a namespace or language outside the pending report', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: {
        es: {
          ns: { a: '' },
          stale: { x: '' }, // namespace not in englishCatalogs
        },
        de: { ns: { a: '' } }, // language not in the configured languages list
      },
    });

    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-0', filename: 'ns.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-0', importStatus: { status: 'OK' } }),
    ]);

    const result = expectUploaded(await run({ name: 'Proj', ...fixture }));

    expect(result.languages).toEqual({ es: ['ns'] });
    expect(calls).toHaveLength(4);
    expect(calls.some((c) => c.options.headers?.['Content-Disposition']?.includes('stale'))).toBe(
      false,
    );
  });
});

describe('memsource-upload-project: validated content integrity', () => {
  it.each(['root', 'language', 'file'] as const)('rejects a linked %s', async (kind) => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const { poDir } = fixture;
    const language = path.join(poDir, 'es');
    const source = { root: poDir, language, file: path.join(language, 'ns.po') };
    const original = source[kind];
    const target = path.join(mkTempRoot(), 'outside');
    fs.renameSync(original, target);
    fs.symlinkSync(target, original, kind === 'file' ? 'file' : 'dir');

    const calls = queueFetch([]);
    await expect(run({ ...fixture, name: 'Proj' })).rejects.toThrow(
      /not a directory|real language directory|regular PO file/,
    );
    expect(calls).toHaveLength(0);
  });

  it('rejects replacement with a link between inspection and opening', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const file = path.join(fixture.poDir, 'es', 'ns.po');
    fsHooks.beforeOpenSync = () => {
      fs.renameSync(file, file + '.original');
      fs.symlinkSync(file + '.original', file);
    };

    const calls = queueFetch([]);
    await expect(run({ ...fixture, name: 'Proj' })).rejects.toThrow(/could not be staged/);
    expect(calls).toHaveLength(0);
  });

  it('uploads the exact bytes validated before any network call, even if the original file is replaced afterward', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const originalPoPath = path.join(fixture.poDir, 'es', 'ns.po');
    const originalContent = fs.readFileSync(originalPoPath);

    const calls = queueFetch(
      [
        emptyProjectListPage(),
        jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
        jsonResponse(201, {
          jobs: [{ uid: 'job-0', filename: 'ns.po', targetLang: 'es' }],
          unsupportedFiles: [],
          warnings: [],
        }),
        jsonResponse(200, { uid: 'job-0', importStatus: { status: 'OK' } }),
      ],
      (callIndex) => {
        if (callIndex === 0) {
          fs.writeFileSync(originalPoPath, 'msgid "a"\nmsgstr "TAMPERED"\n');
        }
      },
    );

    const result = expectUploaded(await run({ name: 'Proj', ...fixture }));

    expect(result.languages).toEqual({ es: ['ns'] });
    const uploadCall = calls[2];
    expect(uploadCall?.options.body).toEqual(originalContent);
  });

  it('fails validation and makes zero remote calls when the source file is replaced with invalid content immediately before staging', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A', b: 'B' } },
      poFiles: { es: { ns: { a: '', b: '' } } },
    });
    const originalPoPath = path.join(fixture.poDir, 'es', 'ns.po');

    fsHooks.beforeOpenSync = () => {
      fs.writeFileSync(originalPoPath, 'msgid "a"\nmsgstr "A es"\n');
    };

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

    let caught: Error | undefined;
    try {
      await run({ name: 'Proj', ...fixture });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(
      /already exists: https:\/\/cloud\.memsource\.com\/web\/project2\/show\/existing-uid/,
    );
    expect(caught?.message).toMatch(/inspect the existing project/i);
    expect(caught?.message).toMatch(/rename or delete/i);
    expect(calls).toHaveLength(1);
  });

  it('fails closed, without creating a project, when the project-list response is malformed', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([jsonResponse(200, { pageNumber: 0, totalPages: 1 })]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/malformed/);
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

  function singleUploadResponses(uid: string) {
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

    const result = expectUploaded(await run({ name: 'Proj', ...fixture }));

    expect(result.uid).toBe('proj-prod');
    expect(calls[1]?.url).toBe(
      'https://cloud.memsource.com/web/api2/v2/projects/applyTemplate/TuQURYmH0mjIpOgNMAQXh3',
    );
  });

  it('creates the project from an explicitly supplied test template', async () => {
    const fixture = singleUploadFixture();
    const calls = queueFetch(singleUploadResponses('proj-test'));

    const result = expectUploaded(
      await run({ name: 'Proj', templateUid: 'OautKu5Jcyq0hOLcWUQDU7', ...fixture }),
    );

    expect(result.uid).toBe('proj-test');
    expect(calls[1]?.url).toBe(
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
      status: 'uploaded',
      uid: 'proj-1',
      url: 'https://cloud.memsource.com/web/project2/show/proj-1',
      languages: { es: ['ns1', 'ns2'], fr: ['ns1', 'ns2'] },
    });
    expect(calls).toHaveLength(2 + uploads.length * 2);
    expect(calls.every((c) => c.options.redirect === 'error')).toBe(true);
  });

  it('maps zh-cn to the zh_cn API language while reading the zh-cn po-dir path', async () => {
    const fixture = buildFixture({
      languages: ['zh-cn'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { 'zh-cn': { ns: { a: '' } } },
    });

    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-0', filename: 'ns.po', targetLang: 'zh_cn' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-0', importStatus: { status: 'OK' } }),
    ]);

    const result = expectUploaded(await run({ name: 'Proj', ...fixture }));

    expect(result.languages).toEqual({ 'zh-cn': ['ns'] });
    const uploadCall = calls[2];
    expect(uploadCall?.options.headers?.Memsource).toBe(JSON.stringify({ targetLangs: ['zh_cn'] }));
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
      jsonResponse(500, { message: 'internal error' }),
    ]);

    let caught: Error | undefined;
    try {
      await run({ name: 'Proj', ...fixture });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/es\/ns1\.po/);
    expect(caught?.message).toMatch(/proj-1/);
    expect(caught?.message).toMatch(/https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-1/);
    expect(caught?.message).toMatch(/Memsource job upload failed/);
    expect(calls).toHaveLength(3);
  });

  it('stops after the second of three jobs fails, never starting the third', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns1: { a: 'A' }, ns2: { b: 'B' }, ns3: { c: 'C' } },
      poFiles: { es: { ns1: { a: '' }, ns2: { b: '' }, ns3: { c: '' } } },
    });

    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'Proj' }),
      jsonResponse(201, {
        jobs: [{ uid: 'job-0', filename: 'ns1.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [],
      }),
      jsonResponse(200, { uid: 'job-0', importStatus: { status: 'OK' } }),
      jsonResponse(500, { message: 'internal error' }),
    ]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/es\/ns2\.po/);
    expect(calls).toHaveLength(5);
    expect(calls.some((c) => c.options.headers?.['Content-Disposition']?.includes('ns3'))).toBe(
      false,
    );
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

describe('memsource-upload-project: authentication and creation failures', () => {
  it('propagates a login failure before any lookup or creation call', async () => {
    vi.stubEnv('MEMSOURCE_TOKEN', undefined);
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(
      /Memsource credentials are required/,
    );
    expect(calls).toHaveLength(0);
  });

  it('propagates a project creation failure without uploading any job', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(500, { message: 'internal error' }),
    ]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(
      /Memsource project creation failed/,
    );
    expect(calls).toHaveLength(2);
  });

  it('rejects an invalid project creation response (no usable uid) without uploading any job', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([emptyProjectListPage(), jsonResponse(201, { name: 'Proj' })]);

    await expect(run({ name: 'Proj', ...fixture })).rejects.toThrow(/did not include a usable uid/);
    expect(calls).toHaveLength(2);
  });

  it('rejects a project creation response with a different returned name, before any job upload', async () => {
    const fixture = buildFixture({
      languages: ['es'],
      englishCatalogs: { ns: { a: 'A' } },
      poFiles: { es: { ns: { a: '' } } },
    });
    const calls = queueFetch([
      emptyProjectListPage(),
      jsonResponse(201, { uid: 'proj-1', name: 'A Different Project' }),
    ]);

    let caught: Error | undefined;
    try {
      await run({ name: 'Proj', ...fixture });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/unexpected project name/);
    expect(caught?.message).not.toMatch(/A Different Project/);
    expect(caught?.message).toMatch(/proj-1/);
    expect(caught?.message).toMatch(/https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-1/);
    expect(calls).toHaveLength(2);
  });
});

describe('memsource-upload-project.ts: TEMPLATE_UID export', () => {
  it('exports the template uid so other scripts have a single source of truth', () => {
    expect(TEMPLATE_UID).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe('module import safety', () => {
  it('does not make a network request merely by importing the module', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.resetModules();
    await vi.importActual('./memsource-upload-project');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

const CLI_TIMEOUT_MS = 30_000;

describe('CLI', { timeout: CLI_TIMEOUT_MS + 5_000 }, () => {
  const webDir = path.join(__dirname, '..', '..');
  const tsNodeBin = path.join(webDir, 'node_modules', '.bin', 'ts-node');
  const tsconfigPath = path.join(__dirname, 'tsconfig.json');
  const scriptPath = path.join(__dirname, 'memsource-upload-project.ts');

  function runCli(args: string[], options: { scriptPath?: string; env?: NodeJS.ProcessEnv } = {}) {
    const result = spawnSync(
      tsNodeBin,
      ['--project', tsconfigPath, options.scriptPath ?? scriptPath, ...args],
      {
        cwd: webDir,
        encoding: 'utf8',
        timeout: CLI_TIMEOUT_MS,
        env: { ...(options.env ?? process.env), TS_NODE_TRANSPILE_ONLY: 'true' },
      },
    );

    if (result.error) {
      throw new Error(
        `Failed to spawn ts-node CLI (${result.error.message}).\n` +
          `stdout: ${result.stdout}\nstderr: ${result.stderr}`,
      );
    }
    if (result.signal) {
      throw new Error(
        `ts-node CLI was killed by signal ${result.signal} ` +
          `(possible timeout after ${CLI_TIMEOUT_MS}ms).\nstdout: ${result.stdout}\n` +
          `stderr: ${result.stderr}`,
      );
    }

    return result;
  }

  it('-h/--help prints usage and exits 0 without requiring --po-dir/--name', () => {
    const result = runCli(['--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/--po-dir <path>/);
    expect(result.stdout).toMatch(/--name <name>/);
  });

  it('exits non-zero with a stderr message and no stdout when --po-dir/--name are missing', () => {
    const result = runCli([]);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(
      /memsource-upload-project failed:.*--po-dir and --name are both required/,
    );
  });

  it('exits non-zero when only --name is supplied', () => {
    const result = runCli(['--name', 'Proj']);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--po-dir and --name are both required/);
  });

  it('rejects an unrecognized flag, including --dry-run, before any work can happen', () => {
    const result = runCli(['--dry-run', '--po-dir', '/tmp/x', '--name', 'Proj']);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unrecognized argument "--dry-run"/);
  });

  it('rejects an unexpected positional argument', () => {
    const result = runCli(['--po-dir', '/tmp/x', '--name', 'Proj', 'extra']);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Unrecognized argument "extra"/);
  });

  it('rejects a value-taking flag given with no value', () => {
    const result = runCli(['--po-dir', '/tmp/x', '--name']);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--name requires a value/);
  });

  it("rejects a flag consumed as another flag's value", () => {
    const result = runCli(['--name', '--po-dir', '/tmp/x']);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--name requires a value/);
  });

  it('rejects an empty inline name', () => {
    expect(runCli(['--name=']).stderr).toMatch(/--name requires a value/);
  });

  it('rejects duplicates across both forms', () => {
    expect(runCli(['--name=-release', '--name', 'B']).stderr).toMatch(/--name may only/);
  });

  it('rejects an ambiguous duplicate option', () => {
    const result = runCli(['--name', 'A', '--po-dir', '/tmp/x', '--name', 'B']);

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/--name may only be given once/);
  });

  function makeCliFixture(englishCatalogs: Record<string, Record<string, string>>) {
    const root = mkTempRoot();
    const scriptsDir = path.join(root, 'i18n-scripts', 'localization');
    fs.mkdirSync(scriptsDir, { recursive: true });
    for (const dep of [
      'memsource-upload-project.ts',
      'memsource-api.ts',
      'i18n-to-po.ts',
      'i18next-conv.d.ts',
      'check-pending-translations.ts',
      'validate-po-output.ts',
      'languages.ts',
    ]) {
      fs.copyFileSync(path.join(__dirname, dep), path.join(scriptsDir, dep));
    }
    fs.symlinkSync(path.join(webDir, 'node_modules'), path.join(root, 'node_modules'), 'dir');

    fs.mkdirSync(path.join(root, 'locales', 'en'), { recursive: true });
    for (const [ns, catalog] of Object.entries(englishCatalogs)) {
      fs.writeFileSync(path.join(root, 'locales', 'en', `${ns}.json`), JSON.stringify(catalog));
    }

    return path.join(scriptsDir, 'memsource-upload-project.ts');
  }

  function writeFetchStub(responses: { status: number; body: unknown }[]): string {
    const root = mkTempRoot();
    const stubPath = path.join(root, 'fetch-stub.js');
    fs.writeFileSync(
      stubPath,
      `const responses = ${JSON.stringify(responses)};
      let i = 0;
      global.fetch = async () => {
        if (i >= responses.length) throw new Error('No more stubbed fetch responses');
        const { status, body } = responses[i++];
        return {
          ok: status >= 200 && status < 300,
          status,
          statusText: 'status ' + status,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      };
      `,
    );
    return stubPath;
  }

  it.each(['SIGINT', 'SIGTERM'] as const)('cleans up staged PO files on %s', (signal) => {
    const fixture = makeCliFixture({ ns: { a: 'A' } });
    const poDir = path.join(mkTempRoot(), 'po-files');
    for (const lang of ['ja', 'zh-cn', 'ko', 'fr', 'es']) {
      writePoFile(path.join(poDir, lang, 'ns.po'), { a: '' }, { a: 'A' });
    }
    const tmp = mkTempRoot();
    const stub = path.join(tmp, 'interrupt.cjs');
    fs.writeFileSync(
      stub,
      `global.fetch = () => {
        process.kill(process.pid, '${signal}');
        return new Promise((resolve) => setTimeout(resolve, 5000));
      };`,
    );
    const { status } = runCli(['--po-dir', poDir, '--name', 'Proj'], {
      scriptPath: fixture,
      env: {
        ...process.env,
        TMPDIR: tmp,
        NODE_OPTIONS: `--require="${stub}"`,
        MEMSOURCE_TOKEN: 'test-token',
      },
    });
    expect(status).toBe(signal === 'SIGINT' ? 130 : 143);
    const remaining = fs.readdirSync(tmp).filter((f) => f.startsWith('memsource-upload-project-'));
    expect(remaining).toEqual([]);
  });

  it('prints machine-readable JSON to stdout and exits 0 on a successful mocked upload', () => {
    const languages = ['ja', 'zh-cn', 'ko', 'fr', 'es'];
    const fixtureScriptPath = makeCliFixture({ ns: { a: 'A' } });
    const root = path.join(fixtureScriptPath, '..', '..', '..');
    const poDir = path.join(root, 'po-files');
    for (const lang of languages) {
      writePoFile(path.join(poDir, lang, 'ns.po'), { a: '' }, { a: 'A' });
    }

    const responses: { status: number; body: unknown }[] = [
      {
        status: 200,
        body: { content: [], pageNumber: 0, pageSize: 50, totalElements: 0, totalPages: 0 },
      },
      { status: 201, body: { uid: 'proj-1', name: '-release' } },
      ...languages.flatMap((lang, i) => {
        const uid = `job-${i}`;
        const targetLang = lang === 'zh-cn' ? 'zh_cn' : lang;
        return [
          {
            status: 201,
            body: {
              jobs: [{ uid, filename: 'ns.po', targetLang }],
              unsupportedFiles: [],
              warnings: [],
            },
          },
          { status: 200, body: { uid, importStatus: { status: 'OK' } } },
        ];
      }),
    ];
    const stubPath = writeFetchStub(responses);

    const result = spawnSync(
      tsNodeBin,
      [
        '-T',
        '-r',
        stubPath,
        '--project',
        tsconfigPath,
        fixtureScriptPath,
        '--po-dir',
        poDir,
        '--name=-release',
      ],
      {
        cwd: webDir,
        encoding: 'utf8',
        timeout: CLI_TIMEOUT_MS,
        env: { ...process.env, MEMSOURCE_TOKEN: 'test-token' },
      },
    );

    expect(result.status).toBe(0);
    const parsed: UploadProjectResult = JSON.parse(result.stdout);
    expect(parsed).toEqual({
      status: 'uploaded',
      uid: 'proj-1',
      url: 'https://cloud.memsource.com/web/project2/show/proj-1',
      languages: Object.fromEntries(languages.map((l) => [l, ['ns']])),
    });
  });
});
