import * as fs from 'fs';
import * as path from 'path';

const BASE_URL = 'https://cloud.memsource.com/web/api2';
const REQUEST_TIMEOUT_MS = 30_000;
const IMPORT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_IMPORT_POLL_TIMEOUT_MS = 300_000;
const MAX_TIMER_MS = 2_147_483_647;
const PROJECT_LIST_PAGE_SIZE = 50;

const MEMSOURCE_API_LANG: ReadonlyMap<string, string> = new Map([['zh-cn', 'zh_cn']]);

export function apiLangFor(lang: string): string {
  return MEMSOURCE_API_LANG.get(lang) ?? lang;
}

export function projectUrl(uid: string): string {
  if (!isUsableUid(uid)) {
    throw new Error(`Invalid Memsource project uid "${uid}": refusing to build a project URL.`);
  }
  return `https://cloud.memsource.com/web/project2/show/${uid}`;
}

function assertPositiveIntegerMs(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new Error(
      `${label} must be a positive integer (ms) up to ${MAX_TIMER_MS}, got ${value}.`,
    );
  }
}

export function resolveImportTimeoutMs(): number {
  const raw = process.env.MEMSOURCE_IMPORT_TIMEOUT_MS;
  if (raw === undefined || raw === '') return DEFAULT_IMPORT_POLL_TIMEOUT_MS;

  const value = Number(raw);
  assertPositiveIntegerMs(value, 'MEMSOURCE_IMPORT_TIMEOUT_MS');
  return value;
}

function redact(text: string, secrets: ReadonlyArray<string | undefined>): string {
  let out = text;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function currentSecrets(token: string): ReadonlyArray<string | undefined> {
  return [token, process.env.MEMSOURCE_PASSWORD];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function hasUnsafePathChars(value: string): boolean {
  return /[\s/\\?#]/.test(value) || /^\.+$/.test(value);
}

export function isUsableUid(
  value: unknown,
  secrets: ReadonlyArray<string | undefined> = [],
): value is string {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  if (hasUnsafePathChars(value)) return false;

  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  if (decoded !== value && hasUnsafePathChars(decoded)) return false;

  return !secrets.some((secret) => typeof secret === 'string' && secret && value.includes(secret));
}

interface ApiFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
}

async function apiFetch(
  token: string,
  apiPath: string,
  operation: string,
  options: ApiFetchOptions = {},
): Promise<unknown> {
  const { method = 'GET', headers = {}, body, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  const secrets = currentSecrets(token);

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${apiPath}`, {
      method,
      headers: { Authorization: `ApiToken ${token}`, ...headers },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Memsource ${operation} failed: ${redact(message, secrets)}`);
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    const safeStatusText = redact(res.statusText, secrets);
    throw new Error(`Memsource ${operation} failed: HTTP ${res.status} ${safeStatusText}`);
  }

  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    throw new Error(`Memsource ${operation} returned a response that is not valid JSON.`);
  }
}

export async function login(): Promise<string> {
  const token = process.env.MEMSOURCE_TOKEN?.trim();
  if (token) return token;

  const userName = process.env.MEMSOURCE_USERNAME;
  const password = process.env.MEMSOURCE_PASSWORD;

  if (!userName?.trim() || !password?.trim()) {
    throw new Error(
      'Memsource credentials are required: set MEMSOURCE_TOKEN, or both ' +
        'MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD.',
    );
  }

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/v3/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName, password }),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Memsource login failed: ${redact(message, [password])}`);
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(
      `Memsource login failed: HTTP ${res.status} ${redact(res.statusText, [password])}`,
    );
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error('Memsource login returned a response that is not valid JSON.');
  }
  if (!isPlainRecord(data) || typeof data.token !== 'string' || !data.token) {
    throw new Error('Memsource login succeeded but no token was returned.');
  }
  return data.token;
}

export interface MemsourceProject {
  uid: string;
  name: string;
}

function isMemsourceProjectEntry(
  value: unknown,
): value is Record<string, unknown> & { name: string } {
  return isPlainRecord(value) && typeof value.name === 'string';
}

const MAX_PROJECT_LIST_PAGES = 1000;

export async function findProjectByName(
  token: string,
  name: string,
): Promise<MemsourceProject | null> {
  const secrets = currentSecrets(token);
  let pageNumber = 0;
  let expectedTotalPages: number | undefined;
  let seenElements = 0;
  let expectedTotalElements: number | undefined;

  for (;;) {
    if (pageNumber >= MAX_PROJECT_LIST_PAGES) {
      throw new Error(
        `Memsource project list search exceeded ${MAX_PROJECT_LIST_PAGES} pages without a ` +
          'definitive result; aborting rather than treating an unbounded search as absence.',
      );
    }

    const query =
      `name=${encodeURIComponent(name)}` +
      `&pageNumber=${pageNumber}` +
      `&pageSize=${PROJECT_LIST_PAGE_SIZE}`;
    const page = await apiFetch(token, `/v1/projects?${query}`, 'project list lookup');

    if (
      !isPlainRecord(page) ||
      !Array.isArray(page.content) ||
      !isNonNegativeSafeInteger(page.totalPages)
    ) {
      throw new Error(
        'Memsource project list response was malformed (missing or invalid "content"/' +
          '"totalPages"); refusing to assume no duplicate project exists.',
      );
    }

    if (expectedTotalPages === undefined) {
      expectedTotalPages = page.totalPages;
    } else if (page.totalPages !== expectedTotalPages) {
      throw new Error(
        `Memsource project list reported inconsistent totalPages (${page.totalPages}, ` +
          `expected ${expectedTotalPages}) while paginating; refusing to assume no ` +
          'duplicate project exists from an incomplete search.',
      );
    }

    if (page.pageNumber !== undefined) {
      if (!isNonNegativeSafeInteger(page.pageNumber) || page.pageNumber !== pageNumber) {
        throw new Error(
          `Memsource project list page mismatch: expected pageNumber ${pageNumber} but the ` +
            'response reported an invalid or different pageNumber; refusing to assume no ' +
            'duplicate project exists from an inconsistent paginated search.',
        );
      }
    }

    if (page.totalElements !== undefined) {
      if (!isNonNegativeSafeInteger(page.totalElements)) {
        throw new Error(
          'Memsource project list response had an invalid "totalElements" field; refusing ' +
            'to assume no duplicate project exists.',
        );
      }
      if (page.totalElements > 0 && page.content.length === 0) {
        throw new Error(
          `Memsource project list reported totalElements=${page.totalElements} but this ` +
            'page had no content; refusing to assume no duplicate project exists.',
        );
      }
      if (expectedTotalElements === undefined) {
        expectedTotalElements = page.totalElements;
      } else if (page.totalElements !== expectedTotalElements) {
        throw new Error(
          `Memsource project list reported inconsistent totalElements ` +
            `(${page.totalElements}, expected ${expectedTotalElements}) while paginating; ` +
            'refusing to assume no duplicate project exists from an incomplete search.',
        );
      }
    }

    if (expectedTotalPages === 0 && page.content.length > 0) {
      throw new Error(
        'Memsource project list reported totalPages=0 but this page had content; refusing ' +
          'to assume no duplicate project exists.',
      );
    }

    if (!page.content.every(isMemsourceProjectEntry)) {
      throw new Error(
        'Memsource project list response contained a malformed project entry (missing or ' +
          'invalid "name"); refusing to assume no duplicate project exists.',
      );
    }

    const match = page.content.find((p) => p.name === name);
    if (match) {
      if (!isUsableUid(match.uid, secrets)) {
        throw new Error(
          `Memsource returned a project named "${name}" with no usable uid; refusing to ` +
            'proceed without a usable project identifier.',
        );
      }
      return { uid: match.uid, name };
    }

    seenElements += page.content.length;
    pageNumber += 1;
    if (pageNumber >= expectedTotalPages) {
      if (expectedTotalElements !== undefined && seenElements !== expectedTotalElements) {
        throw new Error(
          `Memsource project list search completed all ${expectedTotalPages} reported pages ` +
            `but saw ${seenElements} content entries, not the ${expectedTotalElements} ` +
            'reported totalElements; refusing to assume no duplicate project exists from an ' +
            'inconsistent search.',
        );
      }
      return null;
    }
  }
}

export interface MemsourceCreateProjectOptions {
  name: string;
  templateUid: string;
}

export async function createProjectFromTemplate(
  token: string,
  { name, templateUid }: MemsourceCreateProjectOptions,
): Promise<MemsourceProject> {
  if (!isUsableUid(templateUid)) {
    throw new Error(`Invalid Memsource template uid "${templateUid}".`);
  }

  const project = await apiFetch(
    token,
    `/v2/projects/applyTemplate/${templateUid}`,
    'project creation',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    },
  );

  if (!isPlainRecord(project) || !isUsableUid(project.uid, currentSecrets(token))) {
    throw new Error('Memsource project creation response did not include a usable uid.');
  }

  if (project.name !== undefined && project.name !== name) {
    throw new Error(
      `Memsource project creation response returned an unexpected project name (uid: ` +
        `${project.uid}, ${projectUrl(project.uid)}); refusing to upload into a project ` +
        'with unverified metadata. Inspect this project manually in Memsource.',
    );
  }

  return { uid: project.uid, name };
}

async function getJob(
  token: string,
  projectUid: string,
  jobUid: string,
  options: { timeoutMs?: number } = {},
): Promise<unknown> {
  return apiFetch(token, `/v1/projects/${projectUid}/jobs/${jobUid}`, 'job status lookup', {
    timeoutMs: options.timeoutMs,
  });
}

export interface MemsourceJob {
  uid: string;
  importStatus: { status: string };
}

export interface ImportPollConfig {
  intervalMs: number;
  timeoutMs: number;
}

export function resolveImportPollConfig(
  options: { intervalMs?: number; timeoutMs?: number } = {},
): ImportPollConfig {
  const intervalMs = options.intervalMs ?? IMPORT_POLL_INTERVAL_MS;
  assertPositiveIntegerMs(intervalMs, 'Import poll interval');

  const timeoutMs = options.timeoutMs ?? resolveImportTimeoutMs();
  assertPositiveIntegerMs(timeoutMs, 'Import poll timeout');

  return { intervalMs, timeoutMs };
}

async function waitForImport(
  token: string,
  projectUid: string,
  jobUid: string,
  { intervalMs, timeoutMs }: ImportPollConfig,
): Promise<MemsourceJob> {
  const secrets = currentSecrets(token);
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for job ${jobUid} to import.`);
    }

    const raw = await getJob(token, projectUid, jobUid, {
      timeoutMs: Math.min(remaining, REQUEST_TIMEOUT_MS),
    });

    if (!isPlainRecord(raw) || typeof raw.uid !== 'string' || raw.uid !== jobUid) {
      const actualUid =
        isPlainRecord(raw) && typeof raw.uid === 'string' ? redact(raw.uid, secrets) : undefined;
      throw new Error(
        `Memsource returned job uid "${actualUid}" while polling expected job ${jobUid}; ` +
          'aborting rather than trusting a mismatched response.',
      );
    }

    const importStatus = isPlainRecord(raw.importStatus) ? raw.importStatus : undefined;
    const status = typeof importStatus?.status === 'string' ? importStatus.status : undefined;

    const remainingAfterResponse = deadline - Date.now();
    if (remainingAfterResponse <= 0) {
      const safeStatus = redact(status || 'unknown', secrets);
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for job ${jobUid} to import (last status: ` +
          `${safeStatus}).`,
      );
    }

    if (status === 'OK') {
      return { uid: raw.uid, importStatus: { status } };
    }

    if (status === 'ERROR') {
      const rawMessage =
        typeof importStatus?.errorMessage === 'string'
          ? importStatus.errorMessage
          : 'unknown error';
      const message = redact(rawMessage, secrets);
      throw new Error(`Import failed for job ${jobUid}: ${message}`);
    }

    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(intervalMs, remainingAfterResponse)),
    );
  }
}

export interface MemsourceCreateJobOptions {
  projectUid: string;
  apiLang: string;
  filePath: string;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}

export async function createJob(
  token: string,
  { projectUid, apiLang, filePath, pollIntervalMs, pollTimeoutMs }: MemsourceCreateJobOptions,
): Promise<MemsourceJob> {
  const pollConfig = resolveImportPollConfig({
    intervalMs: pollIntervalMs,
    timeoutMs: pollTimeoutMs,
  });
  if (!isUsableUid(projectUid)) {
    throw new Error(`Invalid Memsource project uid "${projectUid}".`);
  }

  const filename = path.basename(filePath);
  const body = fs.readFileSync(filePath);

  const result = await apiFetch(token, `/v1/projects/${projectUid}/jobs`, 'job upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${filename}"`,
      Memsource: JSON.stringify({ targetLangs: [apiLang] }),
    },
    body,
  });

  const secrets = currentSecrets(token);
  if (!isPlainRecord(result)) {
    throw new Error(`Memsource job creation for ${filename} returned an unexpected response.`);
  }

  const validateOptionalArray = (value: unknown, field: string): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      throw new Error(
        `Memsource job creation response for ${filename} had an invalid "${field}" field ` +
          '(expected an array); refusing to trust this response.',
      );
    }
    return value;
  };
  const unsupportedFiles = validateOptionalArray(result.unsupportedFiles, 'unsupportedFiles');
  const warnings = validateOptionalArray(result.warnings, 'warnings');
  const jobs = validateOptionalArray(result.jobs, 'jobs');

  if (unsupportedFiles.length > 0) {
    throw new Error(`Memsource rejected ${filename} as an unsupported file.`);
  }
  if (warnings.length > 0) {
    const warningText = redact(
      warnings
        .map((w) => (isPlainRecord(w) && typeof w.message === 'string' ? w.message : String(w)))
        .join('; '),
      secrets,
    );
    throw new Error(`Memsource reported warnings for ${filename}: ${warningText}`);
  }
  if (jobs.length !== 1) {
    throw new Error(`Expected exactly 1 job to be created for ${filename}, got ${jobs.length}.`);
  }

  const job = jobs[0];
  if (!isPlainRecord(job)) {
    throw new Error(`Memsource job creation for ${filename} returned an invalid job entry.`);
  }
  if (job.filename !== filename) {
    throw new Error(
      `Job filename mismatch for ${filename}: Memsource returned ` +
        `"${redact(String(job.filename), secrets)}".`,
    );
  }
  if (job.targetLang !== apiLang) {
    throw new Error(
      `Job target language mismatch for ${filename}: expected "${apiLang}", ` +
        `got "${redact(String(job.targetLang), secrets)}".`,
    );
  }
  if (!isUsableUid(job.uid, secrets)) {
    throw new Error(`Memsource did not return a usable job uid for ${filename}.`);
  }

  return waitForImport(token, projectUid, job.uid, pollConfig);
}
