/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Regression tests for memsource-download.sh's pagination loop: runs the real script
// as a subprocess against a fixture repo with a fake `memsource` CLI injected via PATH.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPT_PATH = path.join(__dirname, 'memsource-download.sh');

const fixtureRoots = [];

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-download-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

// Writes a marker file so the fixture has translations to commit.
const FAKE_PO_TO_I18N = `const fs = require('fs');
const path = require('path');
const argv = process.argv.slice(2);
const lang = argv[argv.indexOf('-l') + 1];
fs.mkdirSync(path.join('locales', lang), { recursive: true });
fs.writeFileSync(path.join('locales', lang, 'fixture.json'), '{}');
`;

function buildFixtureRoot() {
  const root = mkTempRoot();
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['checkout', '-q', '-b', 'test-branch'], { cwd: root });
  // Isolated from the host's own git identity/commit-signing config.
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root });

  const i18nScriptsDir = path.join(root, 'i18n-scripts');
  fs.mkdirSync(i18nScriptsDir, { recursive: true });
  fs.writeFileSync(path.join(i18nScriptsDir, 'languages.sh'), "export LANGUAGES=( 'es' )\n");
  fs.writeFileSync(path.join(i18nScriptsDir, 'fake-po-to-i18n.js'), FAKE_PO_TO_I18N);
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'memsource-download-fixture',
      version: '0.0.0',
      scripts: { 'po-to-i18n': 'node ./i18n-scripts/fake-po-to-i18n.js' },
    }),
  );
  return root;
}

// Fakes the `memsource` CLI, found via PATH injection. `pages` maps page-number to its
// uids (absent = empty/terminating page); `failOnPage` simulates a job-list failure.
function writeFakeMemsourceCli(root, { pages, downloadCallsFile, failOnPage }) {
  const binDir = path.join(root, 'fake-bin');
  fs.mkdirSync(binDir, { recursive: true });
  const cliPath = path.join(binDir, 'memsource');
  const failOnPageLiteral = failOnPage === undefined ? 'null' : JSON.stringify(String(failOnPage));
  fs.writeFileSync(
    cliPath,
    `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const PAGES = ${JSON.stringify(pages)};
const FAIL_ON_PAGE = ${failOnPageLiteral};
if (argv[0] === 'job' && argv[1] === 'list') {
  const page = argv[argv.indexOf('--page-number') + 1];
  if (FAIL_ON_PAGE !== null && page === FAIL_ON_PAGE) {
    console.error('simulated memsource job list failure');
    process.exit(3);
  }
  process.stdout.write((PAGES[page] || []).join('\\n'));
} else if (argv[0] === 'job' && argv[1] === 'download') {
  fs.appendFileSync(${JSON.stringify(downloadCallsFile)}, JSON.stringify(argv) + '\\n');
} else {
  console.error('fake memsource: unsupported command: ' + argv.join(' '));
  process.exit(1);
}
`,
  );
  fs.chmodSync(cliPath, 0o755);
  return binDir;
}

function readDownloadCalls(downloadCallsFile) {
  const raw = fs.readFileSync(downloadCallsFile, 'utf8').trim();
  return raw === '' ? [] : raw.split('\n').map((line) => JSON.parse(line));
}

function jobIdArgs(call) {
  return call.slice(call.indexOf('--job-id') + 1);
}

// TMPDIR keeps the script's own `mktemp -d` download directory inside the tracked
// fixture root, as a backstop alongside the script's own EXIT-trap cleanup.
function run(root, args, fakeBinDir) {
  const tmpDir = path.join(root, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  return spawnSync('bash', [SCRIPT_PATH, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, PATH: `${fakeBinDir}:${process.env.PATH}`, TMPDIR: tmpDir },
  });
}

describe('memsource-download.sh: Memsource job pagination', () => {
  it('downloads a single page of jobs and stops, including the final uid with no trailing newline', () => {
    const downloadCallsFile = path.join(mkTempRoot(), 'calls.ndjson');
    fs.writeFileSync(downloadCallsFile, '');
    const root = buildFixtureRoot();
    const fakeBinDir = writeFakeMemsourceCli(root, {
      pages: { 0: ['uid1', 'uid2', 'uid3'] },
      downloadCallsFile,
    });

    const result = run(root, ['-p', 'proj-1'], fakeBinDir);

    expect(result.status).toBe(0);
    const calls = readDownloadCalls(downloadCallsFile);
    expect(calls).toHaveLength(1);
    expect(jobIdArgs(calls[0])).toEqual(['uid1', 'uid2', 'uid3']);
  });

  it("downloads each page with exactly that page's uids, with no stale leftovers from the previous page", () => {
    const downloadCallsFile = path.join(mkTempRoot(), 'calls.ndjson');
    fs.writeFileSync(downloadCallsFile, '');
    const root = buildFixtureRoot();
    const fakeBinDir = writeFakeMemsourceCli(root, {
      pages: { 0: ['uid1', 'uid2', 'uid3'], 1: ['uid4', 'uid5'] },
      downloadCallsFile,
    });

    const result = run(root, ['-p', 'proj-1'], fakeBinDir);

    expect(result.status).toBe(0);
    const calls = readDownloadCalls(downloadCallsFile);
    expect(calls).toHaveLength(2);
    expect(jobIdArgs(calls[0])).toEqual(['uid1', 'uid2', 'uid3']);
    // Regression guard for the pre-existing pagination bug: page 2 must be exactly its
    // own uids, never glued to or polluted by leftover elements from page 1's array.
    expect(jobIdArgs(calls[1])).toEqual(['uid4', 'uid5']);
  });

  it('terminates without downloading when the first page is already empty', () => {
    const downloadCallsFile = path.join(mkTempRoot(), 'calls.ndjson');
    fs.writeFileSync(downloadCallsFile, '');
    const root = buildFixtureRoot();
    const fakeBinDir = writeFakeMemsourceCli(root, { pages: {}, downloadCallsFile });

    const result = run(root, ['-p', 'proj-1'], fakeBinDir);

    expect(result.status).toBe(0);
    expect(readDownloadCalls(downloadCallsFile)).toEqual([]);
  });

  it('fails without downloading anything when listing the first page fails', () => {
    const downloadCallsFile = path.join(mkTempRoot(), 'calls.ndjson');
    fs.writeFileSync(downloadCallsFile, '');
    const root = buildFixtureRoot();
    const fakeBinDir = writeFakeMemsourceCli(root, {
      pages: { 0: ['uid1'] },
      downloadCallsFile,
      failOnPage: 0,
    });

    const result = run(root, ['-p', 'proj-1'], fakeBinDir);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Failed to list Memsource jobs for language "es" \(page 0\)/);
    expect(readDownloadCalls(downloadCallsFile)).toEqual([]);
    expect(fs.existsSync(path.join(root, 'locales'))).toBe(false); // po-to-i18n never reached
  });

  it('stops after a listing failure on a later page, without treating it as the end of pagination', () => {
    const downloadCallsFile = path.join(mkTempRoot(), 'calls.ndjson');
    fs.writeFileSync(downloadCallsFile, '');
    const root = buildFixtureRoot();
    const fakeBinDir = writeFakeMemsourceCli(root, {
      pages: { 0: ['uid1', 'uid2'] },
      downloadCallsFile,
      failOnPage: 1,
    });

    const result = run(root, ['-p', 'proj-1'], fakeBinDir);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Failed to list Memsource jobs for language "es" \(page 1\)/);
    // Page 0 was downloaded before the page-1 listing failure stopped the run.
    const calls = readDownloadCalls(downloadCallsFile);
    expect(calls).toHaveLength(1);
    expect(fs.existsSync(path.join(root, 'locales'))).toBe(false); // po-to-i18n never reached
  });
});
