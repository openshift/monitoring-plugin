/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Memsource (Phrase TMS) REST API client: https://developers.phrase.com/en/api/tms. Job/
// project-creation POSTs are never retried, even on 429: the server-side outcome is unknown.

const fs = require('fs');
const path = require('path');

const BASE_URL = 'https://cloud.memsource.com/web/api2';
const REQUEST_TIMEOUT_MS = 30_000;
const IMPORT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_IMPORT_POLL_TIMEOUT_MS = 300_000;
const MAX_TIMER_MS = 2_147_483_647; // setTimeout/AbortSignal.timeout's 32-bit signed-int limit
const PROJECT_LIST_PAGE_SIZE = 50;

// Phrase TMS stores zh-cn's target-language code with an underscore ("zh_cn"); every
// other supported language is identical in both notations.
const MEMSOURCE_API_LANG = {
  'zh-cn': 'zh_cn',
};

function apiLangFor(lang) {
  return MEMSOURCE_API_LANG[lang] || lang;
}

function projectUrl(uid) {
  return `https://cloud.memsource.com/web/project2/show/${uid}`;
}

// Throws rather than silently falling back: a value above MAX_TIMER_MS wraps around in
// Node's timers and fires almost immediately instead of waiting as configured.
function resolveImportTimeoutMs() {
  const raw = process.env.MEMSOURCE_IMPORT_TIMEOUT_MS;
  if (raw === undefined || raw === '') return DEFAULT_IMPORT_POLL_TIMEOUT_MS;

  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new Error(
      `MEMSOURCE_IMPORT_TIMEOUT_MS must be a positive integer (ms) up to ${MAX_TIMER_MS}, ` +
        `got "${raw}".`,
    );
  }
  return value;
}

function redact(text, secrets) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

async function apiFetch(
  token,
  apiPath,
  { method = 'GET', headers = {}, body, timeoutMs = REQUEST_TIMEOUT_MS } = {},
) {
  const secrets = [token, process.env.MEMSOURCE_PASSWORD];
  let res;
  try {
    res = await fetch(`${BASE_URL}${apiPath}`, {
      method,
      headers: { Authorization: `ApiToken ${token}`, ...headers },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // Never include headers (which carry the token) in a thrown error.
    throw new Error(`Memsource API ${method} ${apiPath} failed: ${redact(err.message, secrets)}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const safeText = redact(text, secrets);
    throw new Error(
      `Memsource API ${method} ${apiPath} failed: HTTP ${res.status} ${res.statusText}` +
        (safeText ? ` - ${safeText.slice(0, 500)}` : ''),
    );
  }

  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    throw new Error(`Memsource API ${method} ${apiPath} returned a response that is not valid JSON.`);
  }
}

async function login() {
  if (process.env.MEMSOURCE_TOKEN) {
    return process.env.MEMSOURCE_TOKEN;
  }

  const userName = process.env.MEMSOURCE_USERNAME;
  const password = process.env.MEMSOURCE_PASSWORD;

  if (!userName || !password) {
    throw new Error(
      'Memsource credentials are required: set MEMSOURCE_TOKEN, or both ' +
        'MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD.',
    );
  }

  let res;
  try {
    res = await fetch(`${BASE_URL}/v3/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName, password }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Memsource login failed: ${redact(err.message, [password])}`);
  }

  if (!res.ok) {
    // Deliberately not including the response body here: unlike other endpoints, a
    // login failure body could conceivably echo back request fields.
    throw new Error(`Memsource login failed: HTTP ${res.status} ${res.statusText}`);
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('Memsource login returned a response that is not valid JSON.');
  }
  if (!data || !data.token) {
    throw new Error('Memsource login succeeded but no token was returned.');
  }
  return data.token;
}

async function findProjectByName(token, name) {
  let pageNumber = 0;
  for (;;) {
    const query =
      `name=${encodeURIComponent(name)}` +
      `&pageNumber=${pageNumber}` +
      `&pageSize=${PROJECT_LIST_PAGE_SIZE}`;
    const page = await apiFetch(token, `/v1/projects?${query}`);

    if (!page || !Array.isArray(page.content) || typeof page.totalPages !== 'number') {
      throw new Error(
        'Memsource project list response was malformed (missing or invalid "content"/' +
          '"totalPages"); refusing to assume no duplicate project exists.',
      );
    }

    const match = page.content.find((p) => p && p.name === name);
    if (match) {
      if (!match.uid) {
        throw new Error(
          `Memsource returned a project named "${name}" with no uid; refusing to ` +
            'proceed without a usable project identifier.',
        );
      }
      return match;
    }

    pageNumber += 1;
    if (pageNumber >= page.totalPages) return null;
  }
}

async function createProjectFromTemplate(token, { name, templateUid }) {
  const project = await apiFetch(token, `/v2/projects/applyTemplate/${templateUid}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });

  if (!project || !project.uid) {
    throw new Error('Memsource project creation response did not include a uid.');
  }

  return project;
}

async function getJob(token, projectUid, jobUid, { timeoutMs } = {}) {
  return apiFetch(token, `/v1/projects/${projectUid}/jobs/${jobUid}`, { timeoutMs });
}

async function waitForImport(
  token,
  projectUid,
  jobUid,
  { intervalMs = IMPORT_POLL_INTERVAL_MS, timeoutMs = resolveImportTimeoutMs() } = {},
) {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for job ${jobUid} to import.`);
    }

    const job = await getJob(token, projectUid, jobUid, {
      timeoutMs: Math.min(remaining, REQUEST_TIMEOUT_MS),
    });

    if (!job || job.uid !== jobUid) {
      throw new Error(
        `Memsource returned job uid "${job && job.uid}" while polling expected job ` +
          `${jobUid}; aborting rather than trusting a mismatched response.`,
      );
    }

    const status = job.importStatus && job.importStatus.status;

    // Re-check the deadline after the response lands: one that arrives late must not be
    // accepted as success just because its payload says OK.
    const remainingAfterResponse = deadline - Date.now();
    if (remainingAfterResponse <= 0) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for job ${jobUid} to import ` +
          `(last status: ${status || 'unknown'}).`,
      );
    }

    if (status === 'OK') return job;

    if (status === 'ERROR') {
      const rawMessage = (job.importStatus && job.importStatus.errorMessage) || 'unknown error';
      const message = redact(rawMessage, [token, process.env.MEMSOURCE_PASSWORD]);
      throw new Error(`Import failed for job ${jobUid}: ${message}`);
    }

    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(intervalMs, remainingAfterResponse)),
    );
  }
}

async function createJob(token, { projectUid, apiLang, filePath, pollIntervalMs, pollTimeoutMs }) {
  const filename = path.basename(filePath);
  const body = fs.readFileSync(filePath);

  const result = await apiFetch(token, `/v1/projects/${projectUid}/jobs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${filename}"`,
      Memsource: JSON.stringify({ targetLangs: [apiLang] }),
    },
    body,
  });

  const secrets = [token, process.env.MEMSOURCE_PASSWORD];
  const jobs = (result && result.jobs) || [];
  const unsupportedFiles = (result && result.unsupportedFiles) || [];
  const warnings = (result && result.warnings) || [];

  if (unsupportedFiles.includes(filename)) {
    throw new Error(`Memsource rejected ${filename} as an unsupported file.`);
  }
  if (warnings.length > 0) {
    const warningText = redact(warnings.map((w) => w.message).join('; '), secrets);
    throw new Error(`Memsource reported warnings for ${filename}: ${warningText}`);
  }
  if (jobs.length !== 1) {
    throw new Error(`Expected exactly 1 job to be created for ${filename}, got ${jobs.length}.`);
  }

  const job = jobs[0];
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
  if (!job.uid) {
    throw new Error(`Memsource did not return a job uid for ${filename}; cannot verify import.`);
  }

  return waitForImport(token, projectUid, job.uid, {
    intervalMs: pollIntervalMs,
    timeoutMs: pollTimeoutMs,
  });
}

module.exports = {
  apiLangFor,
  projectUrl,
  resolveImportTimeoutMs,
  login,
  findProjectByName,
  createProjectFromTemplate,
  createJob,
};
