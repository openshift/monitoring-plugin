/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Unit tests for memsource-api.js against a stubbed global fetch - no real network
// calls, no real credentials, no real Memsource access. Each test wires fetch to a
// queue of canned responses matching the schemas verified against the Phrase TMS API
// docs (see the plan this implements).

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  apiLangFor,
  projectUrl,
  resolveImportTimeoutMs,
  login,
  findProjectByName,
  createProjectFromTemplate,
  createJob,
} = require('./memsource-api');

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `status ${status}`,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

// Uses the real Response#json() so the thrown SyntaxError matches production exactly.
function malformedJsonResponse(status, rawText) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `status ${status}`,
    json: () => new Response(rawText).json(),
    text: async () => rawText,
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

let originalEnv;

beforeEach(() => {
  originalEnv = { ...process.env };
  delete process.env.MEMSOURCE_TOKEN;
  delete process.env.MEMSOURCE_USERNAME;
  delete process.env.MEMSOURCE_PASSWORD;
  delete process.env.MEMSOURCE_IMPORT_TIMEOUT_MS;
});

afterEach(() => {
  process.env = originalEnv;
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
});

describe('resolveImportTimeoutMs', () => {
  it('defaults to 300000ms when MEMSOURCE_IMPORT_TIMEOUT_MS is unset', () => {
    expect(resolveImportTimeoutMs()).toBe(300_000);
  });

  it('defaults to 300000ms when MEMSOURCE_IMPORT_TIMEOUT_MS is an empty string', () => {
    process.env.MEMSOURCE_IMPORT_TIMEOUT_MS = '';
    expect(resolveImportTimeoutMs()).toBe(300_000);
  });

  it('accepts a valid positive-integer override', () => {
    process.env.MEMSOURCE_IMPORT_TIMEOUT_MS = '600000';
    expect(resolveImportTimeoutMs()).toBe(600_000);
  });

  it('accepts the maximum timer value', () => {
    process.env.MEMSOURCE_IMPORT_TIMEOUT_MS = '2147483647';
    expect(resolveImportTimeoutMs()).toBe(2_147_483_647);
  });

  it.each([
    ['0', 'zero'],
    ['-1', 'negative'],
    ['1.5', 'non-integer'],
    ['abc', 'non-numeric'],
    ['2147483648', 'above the 32-bit timer limit'],
  ])('rejects %s (%s) rather than silently falling back or wrapping around', (raw) => {
    process.env.MEMSOURCE_IMPORT_TIMEOUT_MS = raw;
    expect(() => resolveImportTimeoutMs()).toThrow(
      /MEMSOURCE_IMPORT_TIMEOUT_MS must be a positive integer/,
    );
  });
});

describe('login', () => {
  it('uses MEMSOURCE_TOKEN directly without calling fetch when set', async () => {
    process.env.MEMSOURCE_TOKEN = 'existing-token';
    const calls = queueFetch([]);

    const token = await login();

    expect(token).toBe('existing-token');
    expect(calls).toHaveLength(0);
  });

  it('calls auth/login with username/password and returns the token', async () => {
    process.env.MEMSOURCE_USERNAME = 'user@example.com';
    process.env.MEMSOURCE_PASSWORD = 'secret';
    const calls = queueFetch([
      jsonResponse(200, { token: 'fresh-token', expires: '2099-01-01T00:00:00Z' }),
    ]);

    const token = await login();

    expect(token).toBe('fresh-token');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://cloud.memsource.com/web/api2/v3/auth/login');
    const body = JSON.parse(calls[0].options.body);
    expect(body).toEqual({ userName: 'user@example.com', password: 'secret' });
  });

  it('throws without calling fetch when no credentials are configured', async () => {
    const calls = queueFetch([]);

    await expect(login()).rejects.toThrow(/credentials are required/);
    expect(calls).toHaveLength(0);
  });

  it('throws when auth/login responds with a non-2xx status', async () => {
    process.env.MEMSOURCE_USERNAME = 'user@example.com';
    process.env.MEMSOURCE_PASSWORD = 'wrong';
    queueFetch([jsonResponse(401, { errorCode: 'UNAUTHORIZED' })]);

    await expect(login()).rejects.toThrow(/Memsource login failed: HTTP 401/);
  });

  it('throws when auth/login succeeds but no token is returned', async () => {
    process.env.MEMSOURCE_USERNAME = 'user@example.com';
    process.env.MEMSOURCE_PASSWORD = 'secret';
    queueFetch([jsonResponse(200, { expires: '2099-01-01T00:00:00Z' })]);

    await expect(login()).rejects.toThrow(/no token was returned/);
  });

  it('never includes the password in a thrown error message', async () => {
    process.env.MEMSOURCE_USERNAME = 'user@example.com';
    process.env.MEMSOURCE_PASSWORD = 'super-secret-password';
    queueFetch([jsonResponse(401, { message: 'nope' })]);

    try {
      await login();
      throw new Error('expected login() to throw');
    } catch (e) {
      expect(e.message).not.toMatch(/super-secret-password/);
    }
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

  it('rejects a matching project that has no uid', async () => {
    queueFetch([
      jsonResponse(200, {
        content: [{ name: 'Exact Name' }],
        pageNumber: 0,
        totalPages: 1,
      }),
    ]);

    await expect(findProjectByName('tok', 'Exact Name')).rejects.toThrow(/no uid/);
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
    expect(calls[0].url).toMatch(/pageNumber=0/);
    expect(calls[1].url).toMatch(/pageNumber=1/);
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

    expect(project).toEqual({ uid: 'proj-1', name: 'My Project', targetLangs: ['es'] });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://cloud.memsource.com/web/api2/v2/projects/applyTemplate/tmpl-1',
    );
    expect(calls[0].options.method).toBe('POST');
    expect(JSON.parse(calls[0].options.body)).toEqual({ name: 'My Project' });
  });

  it('throws on a malformed response missing a uid', async () => {
    queueFetch([jsonResponse(201, { name: 'My Project' })]);

    await expect(
      createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'tmpl-1' }),
    ).rejects.toThrow(/did not include a uid/);
  });

  it('never retries a 429 response - this non-idempotent POST is attempted exactly once', async () => {
    const calls = queueFetch([jsonResponse(429, { message: 'rate limited' })]);

    await expect(
      createProjectFromTemplate('tok', { name: 'My Project', templateUid: 'tmpl-1' }),
    ).rejects.toThrow(/HTTP 429/);
    expect(calls).toHaveLength(1);
  });
});

describe('createJob', () => {
  let tmpDir;
  let filePath;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-api-spec-'));
    filePath = path.join(tmpDir, 'ns.po');
    fs.writeFileSync(filePath, 'msgid "a"\nmsgstr "A es"\n');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function createJobResponse(overrides = {}) {
    return {
      jobs: [{ uid: 'job-1', filename: 'ns.po', targetLang: 'es' }],
      unsupportedFiles: [],
      warnings: [],
      ...overrides,
    };
  }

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
    expect(calls[0].options.headers['Content-Disposition']).toBe('attachment; filename="ns.po"');
    expect(JSON.parse(calls[0].options.headers.Memsource)).toEqual({ targetLangs: ['es'] });
  });

  it('polls through RUNNING before resolving on OK', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'RUNNING' } }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'RUNNING' } }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'OK' } }),
    ]);

    const result = await createJob('tok', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
    });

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

  it('times out, and never treats a missing/unknown status as success', async () => {
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: {} }),
      jsonResponse(200, { uid: 'job-1', importStatus: {} }),
      jsonResponse(200, { uid: 'job-1' }), // missing importStatus entirely
    ]);

    await expect(
      createJob('tok', {
        projectUid: 'proj-1',
        apiLang: 'es',
        filePath,
        pollIntervalMs: 1,
        pollTimeoutMs: 2,
      }),
    ).rejects.toThrow(/Timed out after 2ms waiting for job job-1/);
  });

  it('throws when the file is reported as unsupported', async () => {
    queueFetch([jsonResponse(201, createJobResponse({ unsupportedFiles: ['ns.po'] }))]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/rejected ns\.po as an unsupported file/);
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

  it('throws when the created job has no uid, never attempting to poll it', async () => {
    const calls = queueFetch([
      jsonResponse(201, createJobResponse({ jobs: [{ filename: 'ns.po', targetLang: 'es' }] })),
    ]);

    await expect(
      createJob('tok', { projectUid: 'proj-1', apiLang: 'es', filePath }),
    ).rejects.toThrow(/did not return a job uid/);
    expect(calls).toHaveLength(1); // only the upload POST - no polling GET was attempted
  });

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

  it('enforces the overall poll deadline strictly rather than always waiting the full per-request timeout', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    queueFetch([
      jsonResponse(201, createJobResponse()),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'RUNNING' } }),
      jsonResponse(200, { uid: 'job-1', importStatus: { status: 'OK' } }),
    ]);

    await createJob('tok', {
      projectUid: 'proj-1',
      apiLang: 'es',
      filePath,
      pollIntervalMs: 1,
      pollTimeoutMs: 50,
    });

    // The job-creation POST uses the full request timeout, but every subsequent poll's
    // request timeout must be bounded by the remaining budget (<= pollTimeoutMs), never
    // the default 30s request timeout - otherwise a single slow poll could blow the
    // overall deadline.
    const pollTimeoutArgs = timeoutSpy.mock.calls.slice(1).map((args) => args[0]);
    expect(pollTimeoutArgs.every((ms) => ms <= 50)).toBe(true);
    timeoutSpy.mockRestore();
  });

  it('times out immediately without polling when the deadline has already passed', async () => {
    const calls = queueFetch([jsonResponse(201, createJobResponse())]);

    await expect(
      createJob('tok', {
        projectUid: 'proj-1',
        apiLang: 'es',
        filePath,
        pollIntervalMs: 1,
        pollTimeoutMs: -1,
      }),
    ).rejects.toThrow(/Timed out after -1ms waiting for job job-1 to import\.$/);
    expect(calls).toHaveLength(1); // only the upload POST - no polling GET was attempted
  });
});

describe('error messages never leak credentials', () => {
  it('does not include the Authorization header value in an API error message', async () => {
    queueFetch([jsonResponse(500, { message: 'internal error' })]);

    let caught;
    try {
      await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.message).toMatch(/Memsource API POST/);
    expect(caught.message).not.toMatch(/super-secret-token/);
  });

  it('redacts the token if an API error response body echoes it back', async () => {
    queueFetch([
      jsonResponse(400, { message: 'Unrecognized query parameter(s): super-secret-token' }),
    ]);

    let caught;
    try {
      await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.message).toMatch(/\[REDACTED\]/);
    expect(caught.message).not.toMatch(/super-secret-token/);
  });

  it.each([
    ['short token', 'tok'],
    ['long token', 'a-very-long-super-secret-token-value-1234567890'],
    ['unknown sensitive content', 'ssn=123-45-6789; internal-host=10.0.0.5'],
  ])(
    'never echoes response content into the error on a malformed 2xx body (%s)',
    async (_label, body) => {
      queueFetch([malformedJsonResponse(200, body)]);

      let caught;
      try {
        await createProjectFromTemplate('super-secret-token', { name: 'x', templateUid: 't' });
      } catch (e) {
        caught = e;
      }

      expect(caught).toBeDefined();
      expect(caught.message).toBe(
        'Memsource API POST /v2/projects/applyTemplate/t returned a response that is not valid JSON.',
      );
      expect(caught.message).not.toContain(body);
    },
  );

  it.each([
    ['short password', 'pw'],
    ['long password', 'a-very-long-super-secret-password-value-1234567890'],
    ['unknown sensitive content', 'ssn=123-45-6789; internal-host=10.0.0.5'],
  ])('never echoes response content into the login error on a malformed 2xx body (%s)', async (_label, body) => {
    process.env.MEMSOURCE_USERNAME = 'user@example.com';
    process.env.MEMSOURCE_PASSWORD = 'secretpw';
    queueFetch([malformedJsonResponse(200, body)]);

    let caught;
    try {
      await login();
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.message).toBe('Memsource login returned a response that is not valid JSON.');
    expect(caught.message).not.toContain(body);
  });

  it('redacts the password if login fails with a network error that echoes it back', async () => {
    process.env.MEMSOURCE_USERNAME = 'user@example.com';
    process.env.MEMSOURCE_PASSWORD = 'super-secret-password';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connect ECONNREFUSED while sending super-secret-password');
      }),
    );

    let caught;
    try {
      await login();
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.message).toMatch(/\[REDACTED\]/);
    expect(caught.message).not.toMatch(/super-secret-password/);
  });

  it('redacts the token from job-warning messages that echo it back', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-api-spec-secret-'));
    const filePath = path.join(tmpDir, 'ns.po');
    fs.writeFileSync(filePath, 'msgid "a"\nmsgstr ""\n');

    queueFetch([
      jsonResponse(201, {
        jobs: [{ uid: 'job-1', filename: 'ns.po', targetLang: 'es' }],
        unsupportedFiles: [],
        warnings: [
          { domain: 'STYLEGUIDE', jobPartIds: ['job-1'], message: 'bad token super-secret-token' },
        ],
      }),
    ]);

    let caught;
    try {
      await createJob('super-secret-token', { projectUid: 'proj-1', apiLang: 'es', filePath });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.message).toMatch(/\[REDACTED\]/);
    expect(caught.message).not.toMatch(/super-secret-token/);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
