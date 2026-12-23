import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  apiLangFor,
  createJob,
  createProjectFromTemplate,
  findProjectByName,
  login,
  projectUrl,
  resolveImportPollConfig,
  resolveImportTimeoutMs,
} from './memsource-api';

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

function malformedJsonResponse(status: number, rawText: string) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `status ${status}`,
    json: () => new Response(rawText).json(),
    text: async () => rawText,
  };
}

function queueFetch(responses: ReturnType<typeof jsonResponse>[]): FetchCall[] {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  const fetchMock = vi.fn(async (url: string, options: FetchCall['options']) => {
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

const MEMSOURCE_ENV_VARS = [
  'MEMSOURCE_TOKEN',
  'MEMSOURCE_USERNAME',
  'MEMSOURCE_PASSWORD',
  'MEMSOURCE_IMPORT_TIMEOUT_MS',
] as const;

beforeEach(() => {
  for (const key of MEMSOURCE_ENV_VARS) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('apiLangFor', () => {
  it('maps zh-cn to the underscore form the Memsource template actually stores', () => {
    expect(apiLangFor('zh-cn')).toBe('zh_cn');
  });

  it('passes every other language through unchanged', () => {
    expect(apiLangFor('es')).toBe('es');
    expect(apiLangFor('fr')).toBe('fr');
    expect(apiLangFor('ja')).toBe('ja');
    expect(apiLangFor('ko')).toBe('ko');
  });
});

describe('projectUrl', () => {
  it('builds the known cloud.memsource.com project UI URL pattern', () => {
    expect(projectUrl('abc123')).toBe('https://cloud.memsource.com/web/project2/show/abc123');
  });

  it.each([
    ['empty string', ''],
    ['whitespace-only', '   '],
    ['containing a slash', 'abc/123'],
    ['containing a query separator', 'abc?x=1'],
    ['a single dot segment', '.'],
    ['a dot-dot segment', '..'],
    ['an encoded dot-dot segment', '%2e%2e'],
  ])('rejects a %s uid rather than building an unsafe URL from it', (_label, uid) => {
    expect(() => projectUrl(uid)).toThrow(/Invalid Memsource project uid/);
  });
});

describe('resolveImportTimeoutMs', () => {
  it('defaults to 300000ms when MEMSOURCE_IMPORT_TIMEOUT_MS is unset', () => {
    expect(resolveImportTimeoutMs()).toBe(300_000);
  });

  it('defaults to 300000ms when MEMSOURCE_IMPORT_TIMEOUT_MS is an empty string', () => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', '');
    expect(resolveImportTimeoutMs()).toBe(300_000);
  });

  it('accepts a valid positive-integer override', () => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', '600000');
    expect(resolveImportTimeoutMs()).toBe(600_000);
  });

  it('accepts the maximum timer value', () => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', '2147483647');
    expect(resolveImportTimeoutMs()).toBe(2_147_483_647);
  });

  it.each([
    ['0', 'zero'],
    ['-1', 'negative'],
    ['1.5', 'non-integer'],
    ['abc', 'non-numeric'],
    ['2147483648', 'above the 32-bit timer limit'],
  ])('rejects %s (%s) rather than silently falling back or wrapping around', (raw) => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', raw);
    expect(() => resolveImportTimeoutMs()).toThrow(
      /MEMSOURCE_IMPORT_TIMEOUT_MS must be a positive integer/,
    );
  });
});

describe('resolveImportPollConfig', () => {
  it('defaults interval and timeout when no overrides are given', () => {
    expect(resolveImportPollConfig()).toEqual({ intervalMs: 2_000, timeoutMs: 300_000 });
  });

  it('accepts explicit positive overrides', () => {
    expect(resolveImportPollConfig({ intervalMs: 5, timeoutMs: 10 })).toEqual({
      intervalMs: 5,
      timeoutMs: 10,
    });
  });

  it('propagates an invalid MEMSOURCE_IMPORT_TIMEOUT_MS as a validation failure', () => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', 'not-a-number');
    expect(() => resolveImportPollConfig()).toThrow(
      /MEMSOURCE_IMPORT_TIMEOUT_MS must be a positive integer/,
    );
  });

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fractional', 2000.5],
    ['non-finite', Infinity],
    ['above the 32-bit timer limit', 2_147_483_648],
  ])('rejects a %s pollIntervalMs override', (_label, intervalMs) => {
    expect(() => resolveImportPollConfig({ intervalMs })).toThrow(
      /Import poll interval must be a positive integer/,
    );
  });

  it.each([
    ['zero', 0],
    ['negative', -1],
    ['fractional', 2000.5],
    ['non-finite', Infinity],
    ['above the 32-bit timer limit', 2_147_483_648],
  ])('rejects a %s pollTimeoutMs override', (_label, timeoutMs) => {
    expect(() => resolveImportPollConfig({ timeoutMs })).toThrow(
      /Import poll timeout must be a positive integer/,
    );
  });
});

describe('login', () => {
  it('uses MEMSOURCE_TOKEN directly without calling fetch when set', async () => {
    vi.stubEnv('MEMSOURCE_TOKEN', 'existing-token');
    const calls = queueFetch([]);

    const token = await login();

    expect(token).toBe('existing-token');
    expect(calls).toHaveLength(0);
  });

  it('falls back to username and password when the token is blank', async () => {
    vi.stubEnv('MEMSOURCE_TOKEN', '   ');
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'secret');
    const calls = queueFetch([jsonResponse(200, { token: 'fresh-token' })]);
    await expect(login()).resolves.toBe('fresh-token');
    expect(calls).toHaveLength(1);
  });

  it('calls auth/login with username/password and returns the token', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'secret');
    const calls = queueFetch([
      jsonResponse(200, { token: 'fresh-token', expires: '2099-01-01T00:00:00Z' }),
    ]);

    const token = await login();

    expect(token).toBe('fresh-token');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://cloud.memsource.com/web/api2/v3/auth/login');
    expect(calls[0]?.options.redirect).toBe('error');
    const body = JSON.parse(String(calls[0]?.options.body));
    expect(body).toEqual({ userName: 'user@example.com', password: 'secret' });
  });

  it('throws without calling fetch when no credentials are configured', async () => {
    const calls = queueFetch([]);

    await expect(login()).rejects.toThrow(/credentials are required/);
    expect(calls).toHaveLength(0);
  });

  it('throws when auth/login responds with a non-2xx status', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'wrong');
    const cancel = vi.fn(async () => undefined);
    const response = { ...jsonResponse(401, {}), body: { cancel } };
    queueFetch([response]);

    await expect(login()).rejects.toThrow(/Memsource login failed: HTTP 401/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('throws when auth/login succeeds but no token is returned', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'secret');
    queueFetch([jsonResponse(200, { expires: '2099-01-01T00:00:00Z' })]);

    await expect(login()).rejects.toThrow(/no token was returned/);
  });

  it('never includes the password in a thrown error message', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'super-secret-password');
    queueFetch([jsonResponse(401, { message: 'nope' })]);

    let caught: Error | undefined;
    try {
      await login();
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).not.toMatch(/super-secret-password/);
  });

  it('redacts the password if it is echoed back via statusText', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'super-secret-password');
    queueFetch([
      {
        ok: false,
        status: 401,
        statusText: 'Unauthorized: super-secret-password',
        json: async () => ({}),
        text: async () => '',
      },
    ]);

    let caught: Error | undefined;
    try {
      await login();
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-password/);
  });
});

describe('findProjectByName', () => {
  it('returns null when the only page has no exact match', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Some Other Project' }],
        pageNumber: 0,
        pageSize: 50,
        totalElements: 1,
        totalPages: 1,
      }),
    ]);

    const result = await findProjectByName('tok', 'Exact Name');
    expect(result).toBeNull();
  });

  it('returns null for a completely empty result set', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [],
        pageNumber: 0,
        pageSize: 50,
        totalElements: 0,
        totalPages: 0,
      }),
    ]);

    const result = await findProjectByName('tok', 'Exact Name');
    expect(result).toBeNull();
  });

  it('does not treat a substring match returned by the API as an exact match', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Exact Name (old)' }],
        pageNumber: 0,
        pageSize: 50,
        totalElements: 1,
        totalPages: 1,
      }),
    ]);

    const result = await findProjectByName('tok', 'Exact Name');
    expect(result).toBeNull();
  });

  it('fails closed when the response is missing a content array', async () => {
    queueFetch([jsonResponse(200, { pageNumber: 0, totalPages: 1 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/malformed/);
  });

  it('fails closed when content is not an array', async () => {
    queueFetch([jsonResponse(200, { content: 'not-an-array', pageNumber: 0, totalPages: 1 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/malformed/);
  });

  it('fails closed when totalPages is missing', async () => {
    queueFetch([jsonResponse(200, { content: [], pageNumber: 0 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/malformed/);
  });

  it('fails closed rather than returning null for a negative totalPages', async () => {
    queueFetch([jsonResponse(200, { content: [], pageNumber: 0, totalPages: -1 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/malformed/);
  });

  it('fails closed on a non-plain-record entry in content', async () => {
    queueFetch([jsonResponse(200, { content: [null], pageNumber: 0, totalPages: 1 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/malformed project entry/);
  });

  it('fails closed when a later page reports a pageNumber that does not match the request', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Exact Name (old)' }],
        pageNumber: 0,
        totalPages: 2,
      }),
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Exact Name (old)' }],
        pageNumber: 0,
        totalPages: 2,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/page mismatch/);
  });

  it('fails closed when totalPages changes between requests', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Exact Name (old)' }],
        pageNumber: 0,
        totalPages: 2,
      }),
      jsonResponse(200, {
        content: [{ uid: 'p2', name: 'Exact Name' }],
        pageNumber: 1,
        totalPages: 5,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/inconsistent totalPages/);
  });

  it('rejects a matching project that has no usable uid', async () => {
    queueFetch([
      jsonResponse(200, { content: [{ name: 'Exact Name' }], pageNumber: 0, totalPages: 1 }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/no usable uid/);
  });

  it('rejects a matching project whose uid is whitespace-only', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: '   ', name: 'Exact Name' }],
        pageNumber: 0,
        totalPages: 1,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/no usable uid/);
  });

  it('finds an exact match that only appears on a later page', async () => {
    const calls = queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Exact Name (old)' }],
        pageNumber: 0,
        pageSize: 1,
        totalElements: 2,
        totalPages: 2,
      }),
      jsonResponse(200, {
        content: [{ uid: 'p2', name: 'Exact Name' }],
        pageNumber: 1,
        pageSize: 1,
        totalElements: 2,
        totalPages: 2,
      }),
    ]);

    const result = await findProjectByName('tok', 'Exact Name');

    expect(result).toEqual({ uid: 'p2', name: 'Exact Name' });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toMatch(/pageNumber=0/);
    expect(calls[1]?.url).toMatch(/pageNumber=1/);
    expect(calls.every((c) => c.options.redirect === 'error')).toBe(true);
  });

  it('fails closed rather than returning null for a negative pageNumber', async () => {
    queueFetch([jsonResponse(200, { content: [], totalPages: 1, pageNumber: -1 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/page mismatch/);
  });

  it('fails closed rather than returning null when totalElements contradicts an empty page', async () => {
    queueFetch([
      jsonResponse(200, { content: [], totalPages: 1, totalElements: 1, pageNumber: 0 }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/totalElements=1/);
  });

  it('fails closed rather than returning null when totalPages=0 but the page has content', async () => {
    queueFetch([jsonResponse(200, { content: [{ name: 'other' }], totalPages: 0 })]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(
      /totalPages=0 but this page had content/,
    );
  });

  it('never echoes a malformed pageNumber into the error message, even a synthetic secret', async () => {
    queueFetch([
      jsonResponse(200, { content: [], totalPages: 1, pageNumber: 'super-secret-token' }),
    ]);

    let caught: Error | undefined;
    try {
      await findProjectByName('super-secret-token', 'Exact Name');
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/page mismatch/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('fails closed rather than returning null when totalElements exceeds all content seen across every page', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Other project' }],
        pageNumber: 0,
        totalPages: 1,
        totalElements: 2,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(
      /saw 1 content entries, not the 2 reported totalElements/,
    );
  });

  it('fails closed rather than returning null when content seen exceeds the reported totalElements', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [
          { uid: 'p1', name: 'Other project (1)' },
          { uid: 'p2', name: 'Other project (2)' },
        ],
        pageNumber: 0,
        totalPages: 1,
        totalElements: 1,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(
      /saw 2 content entries, not the 1 reported totalElements/,
    );
  });

  it('fails closed rather than returning null when totalElements changes between requests', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ uid: 'p1', name: 'Other project (1)' }],
        pageNumber: 0,
        totalPages: 2,
        totalElements: 3,
      }),
      jsonResponse(200, {
        content: [{ uid: 'p2', name: 'Other project (2)' }],
        pageNumber: 1,
        totalPages: 2,
        totalElements: 2,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(
      /inconsistent totalElements \(2, expected 3\)/,
    );
  });

  it('still returns null for a legitimate, fully-accounted-for empty search', async () => {
    queueFetch([
      jsonResponse(200, { content: [], pageNumber: 0, totalPages: 1, totalElements: 0 }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).resolves.toBeNull();
  });

  it('allows exactly MAX_PROJECT_LIST_PAGES (1000) requests before aborting an unbounded search', async () => {
    const responses = Array.from({ length: 1000 }, (_, i) =>
      jsonResponse(200, { content: [], pageNumber: i, totalPages: 1001 }),
    );
    const calls = queueFetch(responses);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/exceeded 1000 pages/);
    expect(calls).toHaveLength(1000);
  });
});

describe('createProjectFromTemplate', () => {
  it('posts to the applyTemplate endpoint with the project name', async () => {
    const calls = queueFetch([
      jsonResponse(201, { uid: 'proj-1', name: 'My Project', targetLangs: ['es'] }),
    ]);

    const project = await createProjectFromTemplate('tok', {
      name: 'My Project',
      templateUid: 'tmpl-1',
    });

    expect(project).toEqual({ uid: 'proj-1', name: 'My Project' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://cloud.memsource.com/web/api2/v2/projects/applyTemplate/tmpl-1',
    );
    expect(calls[0]?.options.method).toBe('POST');
    expect(calls[0]?.options.redirect).toBe('error');
    expect(JSON.parse(String(calls[0]?.options.body))).toEqual({ name: 'My Project' });
  });

  it('throws on a malformed response missing a uid', async () => {
    queueFetch([jsonResponse(201, { name: 'My Project' })]);

    await expect(
      createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'tmpl-1' }),
    ).rejects.toThrow(/did not include a usable uid/);
  });

  it('rejects an unusable templateUid before making any HTTP request', async () => {
    const calls = queueFetch([]);

    await expect(
      createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'bad/uid' }),
    ).rejects.toThrow(/Invalid Memsource template uid/);
    expect(calls).toHaveLength(0);
  });

  it('never retries a 429 response - this non-idempotent POST is attempted exactly once', async () => {
    const calls = queueFetch([jsonResponse(429, { message: 'rate limited' })]);

    await expect(
      createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'tmpl-1' }),
    ).rejects.toThrow(/HTTP 429/);
    expect(calls).toHaveLength(1);
  });

  it('rejects a response that echoes back a different project name, without echoing it in the error', async () => {
    queueFetch([jsonResponse(201, { uid: 'proj-1', name: 'A Different Project' })]);

    let caught: Error | undefined;
    try {
      await createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'tmpl-1' });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/unexpected project name/);
    expect(caught?.message).toMatch(/proj-1/);
    expect(caught?.message).not.toMatch(/A Different Project/);
  });

  it('rejects a response whose name echoes back a known credential, without leaking it in the error', async () => {
    queueFetch([jsonResponse(201, { uid: 'proj-1', name: 'super-secret-token' })]);

    let caught: Error | undefined;
    try {
      await createProjectFromTemplate('super-secret-token', {
        name: 'My Project',
        templateUid: 'tmpl-1',
      });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/unexpected project name/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('rejects a present-but-non-string returned name instead of silently trusting the request', async () => {
    queueFetch([jsonResponse(201, { uid: 'proj-1', name: 12345 })]);

    await expect(
      createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'tmpl-1' }),
    ).rejects.toThrow(/unexpected project name/);
  });

  it('accepts a response with no name field, trusting the requested name', async () => {
    queueFetch([jsonResponse(201, { uid: 'proj-1' })]);

    const project = await createProjectFromTemplate('tok', {
      name: 'My Project',
      templateUid: 'tmpl-1',
    });

    expect(project).toEqual({ uid: 'proj-1', name: 'My Project' });
  });
});

describe('createJob', () => {
  let tmpDir: string;
  let filePath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-api-spec-'));
    filePath = path.join(tmpDir, 'ns.po');
    fs.writeFileSync(filePath, 'msgid "a"\nmsgstr "A es"\n');
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function createJobResponse(overrides: Record<string, unknown> = {}) {
    return {
      jobs: [{ uid: 'job-1', filename: 'ns.po', targetLang: 'es' }],
      unsupportedFiles: [],
      warnings: [],
      ...overrides,
    };
  }

  it('rejects an unusable projectUid before making any HTTP request', async () => {
    const calls = queueFetch([]);

    await expect(
      createJob('tok', { projectUid: 'bad uid', apiLang: 'es', filePath }),
    ).rejects.toThrow(/Invalid Memsource project uid/);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['pollIntervalMs', { pollIntervalMs: -1 }, /Import poll interval must be a positive integer/],
    ['pollTimeoutMs', { pollTimeoutMs: -1 }, /Import poll timeout must be a positive integer/],
    [
      'fractional pollTimeoutMs',
      { pollTimeoutMs: 2000.5 },
      /Import poll timeout must be a positive integer/,
    ],
  ])('rejects an invalid %s before making any HTTP request', async (_label, override, pattern) => {
    const calls = queueFetch([]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath, ...override }),
    ).rejects.toThrow(pattern);
    expect(calls).toHaveLength(0);
  });

  it('rejects an invalid MEMSOURCE_IMPORT_TIMEOUT_MS before making any HTTP request', async () => {
    vi.stubEnv('MEMSOURCE_IMPORT_TIMEOUT_MS', 'not-a-number');
    const calls = queueFetch([]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/MEMSOURCE_IMPORT_TIMEOUT_MS must be a positive integer/);
    expect(calls).toHaveLength(0);
  });

  it('uploads, verifies the response, and resolves once importStatus is OK', async () => {
    const calls = queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'OK' } }),
    ]);

    const result = await createJob('tok', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
    });

    expect(result).toEqual({ uid: 'job-1', importStatus: { status: 'OK' } });
    expect(calls[0]?.options.redirect).toBe('error');
    expect(calls[0]?.options.headers?.['Content-Disposition']).toBe('attachment; filename="ns.po"');
    expect(JSON.parse(String(calls[0]?.options.headers?.Memsource))).toEqual({
      targetLangs: ['es'],
    });
  });

  it('polls through RUNNING before resolving on OK', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'RUNNING' } }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'RUNNING' } }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'OK' } }),
    ]);

    const promise = createJob('tok', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
    });
    await vi.advanceTimersByTimeAsync(10);
    const result = await promise;

    expect(result.importStatus.status).toBe('OK');
  });

  it('throws on importStatus ERROR and never treats it as success', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, {
        uid: 'job-1',
        importStatus: { status: 'ERROR', errorMessage: 'bad file' },
      }),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath, pollIntervalMs: 1 }),
    ).rejects.toThrow(/Import failed for job job-1: bad file/);
  });

  it('redacts the token from an ERROR import status message that echoes it back', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, {
        uid: 'job-1',
        importStatus: { status: 'ERROR', errorMessage: 'bad token super-secret-token' },
      }),
    ]);

    let caught: Error | undefined;
    try {
      await createJob('super-secret-token', {
        projectUid: 'proj-1',
        apiLang: 'es',
        filePath,
        pollIntervalMs: 1,
      });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('redacts the token from a late polling response status before it reaches a timeout error', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        callCount += 1;
        if (callCount === 1) {
          return Promise.resolve(jsonResponse(201, createJobResponse()));
        }
        return new Promise((resolve) => {
          setTimeout(
            () =>
              resolve(
                jsonResponse(200, { uid: 'job-1', importStatus: { status: 'super-secret-token' } }),
              ),
            50,
          );
        });
      }),
    );

    let caught: Error | undefined;
    const promise = createJob('super-secret-token', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
      pollTimeoutMs: 10,
    }).catch((e: unknown) => {
      caught = e instanceof Error ? e : undefined;
    });
    await vi.advanceTimersByTimeAsync(100);
    await promise;

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/Timed out after 10ms waiting for job job-1/);
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('times out after the deadline elapses while polling, never treating a missing/unknown status as success', async () => {
    const calls = queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: {} }),
      jsonResponse(200, { uid: 'job-1', importStatus: {} }),
      jsonResponse(200, { uid: 'job-1' }), // missing importStatus entirely
    ]);

    const promise = createJob('tok', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
      pollTimeoutMs: 2,
    });
    const assertion = expect(promise).rejects.toThrow(/Timed out after 2ms waiting for job job-1/);
    await vi.advanceTimersByTimeAsync(10);
    await assertion;

    expect(calls.length).toBeGreaterThanOrEqual(3); // POST + at least 2 GET polls
  });

  it('throws when the file is reported as unsupported', async () => {
    queueFetch([jsonResponse(201, createJobResponse({ unsupportedFiles: ['ns.po'] }))]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/rejected ns\.po as an unsupported file/);
  });

  it('throws when unsupportedFiles is non-empty even without an exact filename match', async () => {
    queueFetch([jsonResponse(201, createJobResponse({ unsupportedFiles: [null] }))]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/^Memsource rejected ns\.po as an unsupported file\.$/);
  });

  it('never echoes a reported-unsupported-file entry into the error message, even a synthetic secret', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse({ unsupportedFiles: ['super-secret-token'] })),
    ]);

    let caught: Error | undefined;
    try {
      await createJob('super-secret-token', { projectUid: 'proj-1', apiLang: 'es', filePath });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('throws when the response includes warnings', async () => {
    queueFetch([
      jsonResponse(
        201,
        createJobResponse({
          warnings: [{ domain: 'DUPLICATE_FILE', jobPartIds: ['job-1'], message: 'duplicate' }],
        }),
      ),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/reported warnings for ns\.po: duplicate/);
  });

  it.each([
    ['warnings', { warnings: 'not-an-array' }],
    ['unsupportedFiles', { unsupportedFiles: 'not-an-array' }],
    ['jobs', { jobs: 'not-an-array' }],
  ])(
    'rejects a creation response before polling when "%s" is present but not an array',
    async (field, override) => {
      const calls = queueFetch([jsonResponse(201, createJobResponse(override))]);

      await expect(
        createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
      ).rejects.toThrow(new RegExp(`invalid "${field}" field`));
      expect(calls).toHaveLength(1); // only the upload POST - no polling GET was attempted
    },
  );

  it('throws when the response contains an unexpected number of jobs', async () => {
    queueFetch([jsonResponse(201, createJobResponse({ jobs: [] }))]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/Expected exactly 1 job to be created for ns\.po, got 0/);
  });

  it('throws on a returned filename mismatch', async () => {
    queueFetch([
      jsonResponse(
        201,
        createJobResponse({ jobs: [{ uid: 'job-1', filename: 'other.po', targetLang: 'es' }] }),
      ),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/Job filename mismatch for ns\.po/);
  });

  it('throws on a returned target-language mismatch', async () => {
    queueFetch([
      jsonResponse(
        201,
        createJobResponse({ jobs: [{ uid: 'job-1', filename: 'ns.po', targetLang: 'fr' }] }),
      ),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/Job target language mismatch for ns\.po: expected "es", got "fr"/);
  });

  it('throws when the created job has no usable uid, never attempting to poll it', async () => {
    const calls = queueFetch([
      jsonResponse(201, createJobResponse({ jobs: [{ filename: 'ns.po', targetLang: 'es' }] })),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/did not return a usable job uid/);
    expect(calls).toHaveLength(1); // only the upload POST - no polling GET was attempted
  });

  it.each([
    ['the token', 'super-secret-token'],
    ['a path-traversal dot segment', '..'],
    ['an encoded path-traversal dot segment', '%2e%2e'],
  ])(
    'rejects a created job uid of %s before ever using it to build a polling URL',
    async (_label, jobUid) => {
      const calls = queueFetch([
        jsonResponse(
          201,
          createJobResponse({ jobs: [{ uid: jobUid, filename: 'ns.po', targetLang: 'es' }] }),
        ),
      ]);

      let caught: Error | undefined;
      try {
        await createJob('super-secret-token', { projectUid: 'proj-1', apiLang: 'es', filePath });
      } catch (e) {
        caught = e instanceof Error ? e : undefined;
      }

      expect(caught).toBeDefined();
      expect(caught?.message).toMatch(/did not return a usable job uid/);
      expect(caught?.message).not.toMatch(/super-secret-token/);
      expect(calls).toHaveLength(1); // only the upload POST - no polling GET was attempted
    },
  );

  it('never retries a 429 on job creation - this non-idempotent POST is attempted exactly once', async () => {
    const calls = queueFetch([jsonResponse(429, { message: 'rate limited' })]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/HTTP 429/);
    expect(calls).toHaveLength(1);
  });

  it('aborts if a poll returns a job uid that does not match the one being polled', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'some-other-job', importStatus: { status: 'OK' } }),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath, pollIntervalMs: 1 }),
    ).rejects.toThrow(/aborting rather than trusting a mismatched response/);
  });

  it('redacts the token from a mismatched poll job uid that echoes it back', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'super-secret-token', importStatus: { status: 'OK' } }),
    ]);

    let caught: Error | undefined;
    try {
      await createJob('super-secret-token', {
        projectUid: 'proj-1',
        apiLang: 'es',
        filePath,
        pollIntervalMs: 1,
      });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('enforces the overall poll deadline strictly rather than always waiting the full per-request timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'RUNNING' } }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'OK' } }),
    ]);

    const promise = createJob('tok', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
      pollTimeoutMs: 50,
    });
    await vi.advanceTimersByTimeAsync(10);
    await promise;

    const pollTimeoutArgs = timeoutSpy.mock.calls.slice(1).map((args) => args[0]);
    expect(pollTimeoutArgs.length).toBeGreaterThan(0);
    expect(pollTimeoutArgs.every((ms) => ms <= 50)).toBe(true);
    timeoutSpy.mockRestore();
  });

  it('actually aborts the in-flight poll request when its deadline fires, not just calls AbortSignal.timeout', async () => {
    vi.useRealTimers();
    let observedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options: { method?: string; signal?: AbortSignal }) => {
        if (options.method === 'POST') return jsonResponse(201, createJobResponse());
        observedSignal = options.signal;
        await new Promise((resolve) => options.signal?.addEventListener('abort', resolve));
        throw new DOMException('The operation was aborted.', 'TimeoutError');
      }),
    );

    await expect(
      createJob('tok', {
        projectUid: 'proj-1',
        apiLang: 'es',
        filePath,
        pollIntervalMs: 1000,
        pollTimeoutMs: 20,
      }),
    ).rejects.toThrow(/aborted/i);

    expect(observedSignal).toBeInstanceOf(AbortSignal);
    expect(observedSignal?.aborted).toBe(true);
  });
});

describe('error messages never leak credentials', () => {
  it('does not include the Authorization header value in an API error message', async () => {
    queueFetch([jsonResponse(500, { message: 'internal error' })]);

    let caught: Error | undefined;
    try {
      await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/Memsource project creation failed/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it('never includes response body content in an API error message, redacted or otherwise', async () => {
    queueFetch([
      jsonResponse(400, { message: 'Unrecognized query parameter(s): super-secret-token' }),
    ]);

    let caught: Error | undefined;
    try {
      await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toBe('Memsource project creation failed: HTTP 400 status 400');
    expect(caught?.message).not.toMatch(/super-secret-token/);
    expect(caught?.message).not.toMatch(/Unrecognized/);
  });

  it('preserves the HTTP error if cancelling the response body fails', async () => {
    const cancel = vi.fn().mockRejectedValue(new Error('cancel failed'));
    const response = { ...jsonResponse(503, {}), body: { cancel } };
    queueFetch([response]);

    await expect(findProjectByName('token', 'project')).rejects.toThrow(/HTTP 503/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('redacts the token if it is echoed back via statusText', async () => {
    queueFetch([
      {
        ok: false,
        status: 500,
        statusText: 'Internal Error: super-secret-token',
        json: async () => ({}),
        text: async () => '',
      },
    ]);

    let caught: Error | undefined;
    try {
      await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-token/);
  });

  it.each([
    ['short token', 'tok'],
    ['long token', 'a-very-long-super-secret-token-value-1234567890'],
    ['unknown sensitive content', 'ssn=123-45-6789; internal-host=10.0.0.5'],
  ])(
    'never echoes response content into the error on a malformed 2xx body (%s)',
    async (_label, body) => {
      queueFetch([malformedJsonResponse(200, body)]);

      let caught: Error | undefined;
      try {
        await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
      } catch (e) {
        caught = e instanceof Error ? e : undefined;
      }

      expect(caught).toBeDefined();
      expect(caught?.message).toBe(
        'Memsource project creation returned a response that is not valid JSON.',
      );
      expect(caught?.message).not.toContain(body);
    },
  );

  it.each([
    ['short password', 'pw'],
    ['long password', 'a-very-long-super-secret-password-value-1234567890'],
    ['unknown sensitive content', 'ssn=123-45-6789; internal-host=10.0.0.5'],
  ])(
    'never echoes response content into the login error on a malformed 2xx body (%s)',
    async (_label, body) => {
      vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
      vi.stubEnv('MEMSOURCE_PASSWORD', 'secretpw');
      queueFetch([malformedJsonResponse(200, body)]);

      let caught: Error | undefined;
      try {
        await login();
      } catch (e) {
        caught = e instanceof Error ? e : undefined;
      }

      expect(caught).toBeDefined();
      expect(caught?.message).toBe('Memsource login returned a response that is not valid JSON.');
      expect(caught?.message).not.toContain(body);
    },
  );

  it('redacts the password if login fails with a network error that echoes it back', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'user@example.com');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'super-secret-password');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connect ECONNREFUSED while sending super-secret-password');
      }),
    );

    let caught: Error | undefined;
    try {
      await login();
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-password/);
  });

  it('redacts the token from job-warning messages that echo it back', async () => {
    const warnTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-api-spec-secret-'));
    const warnFilePath = path.join(warnTmpDir, 'ns.po');
    fs.writeFileSync(warnFilePath, 'msgid "a"\nmsgstr ""\n');

    queueFetch([
      jsonResponse(201, {
        jobs: [{ uid: 'job-1', filename: 'ns.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [
          { domain: 'STYLEGUIDE', jobPartIds: ['job-1'], message: 'bad token super-secret-token' },
        ],
      }),
    ]);

    let caught: Error | undefined;
    try {
      await createJob('super-secret-token', {
        projectUid: 'proj-1',
        apiLang: 'es',
        filePath: warnFilePath,
      });
    } catch (e) {
      caught = e instanceof Error ? e : undefined;
    }

    expect(caught).toBeDefined();
    expect(caught?.message).toMatch(/\[REDACTED\]/);
    expect(caught?.message).not.toMatch(/super-secret-token/);

    fs.rmSync(warnTmpDir, { recursive: true, force: true });
  });
});

describe('module import safety', () => {
  it('does not make a network request merely by importing the module', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.resetModules();
    await vi.importActual('./memsource-api');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
