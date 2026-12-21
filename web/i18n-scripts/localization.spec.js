/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Integration tests for localization.js: each test builds its own isolated fixture "web"
// directory and runs the real script against it as a subprocess. The real repository is never used.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync, spawn } = require('node:child_process');

const SCRIPT_PATH = path.join(__dirname, 'localization.js');
const REAL_NODE_MODULES = path.join(__dirname, '..', 'node_modules');
const REAL_SCRIPT_FILES = [
  'localization.js',
  'export-pos.sh',
  'i18n-to-po.js',
  'check-pending-translations.js',
  'validate-po-output.js',
  'memsource-upload-project.js',
  'memsource-api.js',
];

const fixtureRoots = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'localization-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

// i18nToPoScript overrides the fixture's package.json "i18n:to-po" script, so tests can
// simulate a failing/slow/invalid exporter without touching the real i18n-to-po.js.
function buildFixtureRepo({
  languages,
  catalogs,
  namespaceFile = 'ns.json',
  i18nToPoScript = 'node ./i18n-scripts/i18n-to-po.js',
  extraFiles = {},
}) {
  const root = mkTempRoot();

  execFileSync('git', ['init', '-q'], { cwd: root });

  const i18nScriptsDir = path.join(root, 'i18n-scripts');
  fs.mkdirSync(i18nScriptsDir, { recursive: true });
  for (const f of REAL_SCRIPT_FILES) {
    fs.copyFileSync(path.join(__dirname, f), path.join(i18nScriptsDir, f));
  }
  fs.chmodSync(path.join(i18nScriptsDir, 'export-pos.sh'), 0o755);

  fs.writeFileSync(
    path.join(i18nScriptsDir, 'languages.sh'),
    `export LANGUAGES=( ${languages.map((l) => `'${l}'`).join(' ')} )\n`,
  );

  const localesDir = path.join(root, 'locales');
  fs.mkdirSync(path.join(localesDir, 'en'), { recursive: true });
  fs.writeFileSync(path.join(localesDir, 'en', namespaceFile), JSON.stringify(catalogs.en));

  for (const [lang, content] of Object.entries(catalogs)) {
    if (lang === 'en') continue;
    const dir = path.join(localesDir, lang);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, namespaceFile), JSON.stringify(content));
  }

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'localization-fixture',
      scripts: { 'i18n:to-po': i18nToPoScript },
    }),
  );

  for (const [relPath, content] of Object.entries(extraFiles)) {
    const filePath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
  }

  fs.symlinkSync(REAL_NODE_MODULES, path.join(root, 'node_modules'));

  return root;
}

function runDryRun(root, args, extraEnv = {}) {
  return spawnSync('node', [SCRIPT_PATH, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, ...extraEnv },
  });
}

// Waits for a pattern in the child's combined stdout so far, resolving with the first
// capture group. Used to know exactly when it's safe to send a signal, deterministically.
function waitForStdoutMatch(child, pattern, label) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => {
      reject(new Error(`timed out waiting for ${label}; stdout so far: ${stdout}`));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      const match = stdout.match(pattern);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
  });
}

function waitForWorkspaceLine(child) {
  return waitForStdoutMatch(child, /Workspace: (\S+)/, 'workspace line');
}

// Printed the instant the fixture exporter starts, proving the descendant actually exists
// rather than assuming export-pos.sh has gotten around to spawning it.
function waitForExporterReady(child) {
  return waitForStdoutMatch(child, /(EXPORTER_READY)/, 'exporter readiness marker');
}

// Guarantees the test-spawned orchestrator never outlives the test. Prefers graceful SIGTERM so
// its own handler can terminate descendants and clean up; escalates to SIGKILL only if needed.
async function killAndWait(child, workspacePath) {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      child.kill('SIGTERM');
      if ((await Promise.race([exited.then(() => 'exited'), sleep(5000)])) !== 'exited') {
        child.kill('SIGKILL');
        await exited;
      }
    } catch {
      // already gone
    }
  }
  // Explicit fallback: a forced SIGKILL bypasses the orchestrator's own cleanup, so remove
  // its workspace directly instead of leaking a directory under the OS temp dir.
  if (workspacePath && fs.existsSync(workspacePath)) {
    fs.rmSync(workspacePath, { recursive: true, force: true });
  }
}

// Prints a readiness marker before sleeping, and writes a sentinel 3s in if asked to - used by
// signal-handling and workspace-isolation tests so "was it actually running yet" is never guessed.
const SLOW_EXPORTER_SCRIPT = `
  const fs = require('fs');
  console.log('EXPORTER_READY');
  setTimeout(() => {
    if (process.env.SENTINEL_PATH) fs.writeFileSync(process.env.SENTINEL_PATH, 'survived');
  }, 3000);
`;

// Builds a fake sendmail that exits immediately without reading stdin, so writing the
// message to it can EPIPE - unlike buildFakeSendmail, which always consumes stdin first.
function buildImmediatelyExitingSendmail(exitCode = 1) {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-sendmail-noread-'));
  fixtureRoots.push(binDir);
  fs.writeFileSync(path.join(binDir, 'sendmail'), `#!/usr/bin/env bash\nexit ${exitCode}\n`);
  fs.chmodSync(path.join(binDir, 'sendmail'), 0o755);
  return { binDir };
}

// Builds a fake sendmail in its own directory (never the fixture repo root), recording
// its argv/stdin to files tests can assert on. Never sends a real email.
function buildFakeSendmail(exitCode = 0) {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-sendmail-bin-'));
  fixtureRoots.push(binDir);
  const argsFile = path.join(binDir, 'args.txt');
  const stdinFile = path.join(binDir, 'stdin.txt');
  const script = [
    '#!/usr/bin/env bash',
    `printf '%s\\n' "$@" > ${JSON.stringify(argsFile)}`,
    `cat > ${JSON.stringify(stdinFile)}`,
    `exit ${exitCode}`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(binDir, 'sendmail'), script);
  fs.chmodSync(path.join(binDir, 'sendmail'), 0o755);
  return { binDir, argsFile, stdinFile };
}

function pathWithoutSendmail() {
  return (process.env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => {
      if (!fs.existsSync(path.join(dir, 'sendmail'))) return dir;
      const shadow = fs.mkdtempSync(path.join(os.tmpdir(), 'no-sendmail-'));
      fixtureRoots.push(shadow);
      for (const entry of fs.readdirSync(dir)) {
        if (entry === 'sendmail') continue;
        try {
          fs.symlinkSync(path.join(dir, entry), path.join(shadow, entry));
        } catch {
          // best-effort: a handful of unreadable/odd entries shouldn't break the shadow dir
        }
      }
      return shadow;
    })
    .join(path.delimiter);
}

describe('localization.js: argument validation', () => {
  it('fails when -v and -s are missing', () => {
    const result = runDryRun(mkTempRoot(), ['-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/-v <version> and -s <sprint> are required/);
  });

  it('fails when -v has an invalid format', () => {
    const result = runDryRun(mkTempRoot(), ['-v', 'not-a-version', '-s', '258', '-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/-v <version> must look like/);
  });

  it('fails when -s has an invalid format', () => {
    const result = runDryRun(mkTempRoot(), ['-v', '4.21', '-s', 'sprint-258', '-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/-s <sprint> must be a plain number/);
  });

  it('rejects a version value containing a newline', () => {
    const result = runDryRun(mkTempRoot(), ['-v', '4.21\n', '-s', '258', '-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/-v <version> must look like/);
  });

  it('rejects a sprint value containing a newline', () => {
    const result = runDryRun(mkTempRoot(), ['-v', '4.21', '-s', '258\n', '-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/-s <sprint> must be a plain number/);
  });

  it('rejects --live without --live-from', () => {
    const result = runDryRun(mkTempRoot(), ['-v', '4.21', '-s', '258', '--live']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live requires --live-from/);
  });

  it('rejects --live combined with -n/--dry-run', () => {
    const result = runDryRun(mkTempRoot(), ['-v', '4.21', '-s', '258', '--live', '-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live cannot be combined with -n\/--dry-run or --test-email/);
  });

  it('rejects --live combined with --test-email', () => {
    const result = runDryRun(mkTempRoot(), [
      '-v',
      '4.21',
      '-s',
      '258',
      '--live',
      '--test-email',
      'test@example.com',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live cannot be combined with -n\/--dry-run or --test-email/);
  });

  it('fails when not run from a "web"-shaped directory', () => {
    const root = mkTempRoot(); // no i18n-scripts/ at all
    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/run this script from the 'web' directory/);
  });

  it('fails when the repository is in a detached-HEAD state (no current branch)', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A' }, es: { a: 'A es' } },
    });
    // Disposable fixture repo under the OS temp dir, deleted in afterEach - not a real
    // commit, so signing it serves no purpose; gpgsign is disabled for just this call.
    execFileSync(
      'git',
      [
        '-c',
        'user.email=a@b.c',
        '-c',
        'user.name=test',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'init',
      ],
      { cwd: root },
    );
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    execFileSync('git', ['checkout', '-q', '--detach', sha], { cwd: root });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/could not determine the current git branch/);
  });
});

describe('localization.js: dry run is the default', () => {
  it('runs a dry run when no mode flag is given at all', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Dry run complete/);
  }, 20000);

  it('runs a dry run when --dry-run is given explicitly', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '--dry-run']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Dry run complete/);
  }, 20000);
});

describe('localization.js: no pending translations', () => {
  it('exits 0 without generating any PO files', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es', b: 'B es' } },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/No pending translations/);
    expect(result.stdout).not.toMatch(/Workspace:/);
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  });
});

describe('localization.js: pending translations exist', () => {
  it('runs the full preview successfully and cleans up its temporary workspace', () => {
    const root = buildFixtureRepo({
      languages: ['es', 'fr'],
      catalogs: {
        en: { a: 'A', b: 'B', c: 'C' },
        es: { a: 'A es' },
        fr: { a: 'A fr', b: 'B fr' },
      },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Pending translations found/);
    expect(result.stdout).toMatch(/es\s+ns\s+3\s+2\s+2\s+ok/);
    expect(result.stdout).toMatch(/fr\s+ns\s+3\s+1\s+1\s+ok/);
    expect(result.stdout).toMatch(/Memsource upload preview/);
    expect(result.stdout).toMatch(/Localization request email preview/);
    expect(result.stdout).toMatch(/MEMSOURCE_PROJECT_LINK_PLACEHOLDER/);
    expect(result.stdout).toMatch(/Dry run complete/);

    const workspaceMatch = result.stdout.match(/Workspace: (\S+)/);
    expect(workspaceMatch).not.toBeNull();
    expect(fs.existsSync(workspaceMatch[1])).toBe(false);
  }, 20000);

  it('shows the real memsource-upload-project.js template uid in the dry-run preview', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
    });
    const { TEMPLATE_UID } = require('./memsource-upload-project');

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).toBe(0);
    // Single source of truth: the dry-run preview must never drift from the uid
    // memsource-upload-project.js actually uses for --live.
    expect(result.stdout).toMatch(`Template UID: ${TEMPLATE_UID}`);
  }, 20000);

  it('preserves a pre-existing po-files directory in the fixture repository', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
    });

    const sentinelDir = path.join(root, 'po-files');
    const sentinelFile = path.join(sentinelDir, 'sentinel.txt');
    fs.mkdirSync(sentinelDir, { recursive: true });
    fs.writeFileSync(sentinelFile, 'DO NOT TOUCH');

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).toBe(0);
    expect(fs.readFileSync(sentinelFile, 'utf8')).toBe('DO NOT TOUCH');
    expect(fs.readdirSync(sentinelDir)).toEqual(['sentinel.txt']);
  }, 20000);

  it('validates zh-cn successfully, like any other language (locales/zh/ -> zh-cn export)', () => {
    const root = buildFixtureRepo({
      languages: ['zh-cn'],
      catalogs: {
        en: { a: 'A', b: 'B' },
        zh: { a: 'A zh' },
      },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/zh-cn\s+ns\s+2\s+1\s+1\s+ok/);
    expect(result.stdout).toMatch(/Dry run complete/);
  }, 20000);

  it('fails clearly, without any network/CLI side effects, when memsource-upload-project.js exports an invalid uid', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js':
          'module.exports = { TEMPLATE_UID: "bad uid!" };\n',
      },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/exported an invalid template uid/i);
  }, 20000);

  it('fails clearly when memsource-upload-project.js itself fails to load', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': 'throw new Error("boom");\n',
      },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/could not load the Memsource template UID/);
  }, 20000);

  it.each([
    ['module.exports = {};\n', 'a missing TEMPLATE_UID export'],
    ['module.exports = { TEMPLATE_UID: null };\n', 'a null TEMPLATE_UID'],
    ['module.exports = { TEMPLATE_UID: 169304 };\n', 'a numeric TEMPLATE_UID'],
    ['module.exports = { TEMPLATE_UID: "" };\n', 'an empty-string TEMPLATE_UID'],
  ])(
    // console.log(undefined/null/169304) would print a string matching a naive shell
    // regex; validation must check the real JS value's type, not the printed text.
    'rejects %s (%s) instead of printing it as if it were valid',
    (fileContent) => {
      const root = buildFixtureRepo({
        languages: ['es'],
        catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
        extraFiles: { 'i18n-scripts/memsource-upload-project.js': fileContent },
      });

      const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toMatch(/Template UID:/);
      expect(result.stderr).toMatch(/could not load the Memsource template UID/);
    },
    20000,
  );
});

describe('localization.js: end-to-end failures', () => {
  it('fails with a non-zero exit, cleans up, and shows no upload/email preview when the exporter fails', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: {} },
      i18nToPoScript: 'node -e "process.exit(1)"',
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/PO export pipeline failed/);
    expect(result.stdout).not.toMatch(/Memsource upload preview/);
    expect(result.stdout).not.toMatch(/Localization request email preview/);

    const workspaceMatch = result.stdout.match(/Workspace: (\S+)/);
    expect(workspaceMatch).not.toBeNull();
    expect(fs.existsSync(workspaceMatch[1])).toBe(false);
  }, 20000);

  it('fails with a non-zero exit, cleans up, and shows no upload/email preview when the exporter produces invalid PO output', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: {} },
      i18nToPoScript: 'node ./i18n-scripts/fake-invalid-exporter.js',
      extraFiles: {
        'i18n-scripts/fake-invalid-exporter.js': `
          const fs = require('fs');
          const path = require('path');
          const args = process.argv.slice(2);
          const f = args[args.indexOf('-f') + 1];
          const l = args[args.indexOf('-l') + 1];
          fs.mkdirSync(path.join('po-files', l), { recursive: true });
          const garbage = 'this is not valid po content @#$%^&*';
          fs.writeFileSync(path.join('po-files', l, f + '.po'), garbage);
        `,
      },
    });

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/PO validation failed/);
    expect(result.stdout).not.toMatch(/Memsource upload preview/);
    expect(result.stdout).not.toMatch(/Localization request email preview/);

    const workspaceMatch = result.stdout.match(/Workspace: (\S+)/);
    expect(workspaceMatch).not.toBeNull();
    expect(fs.existsSync(workspaceMatch[1])).toBe(false);
  }, 20000);

  function buildSlowExporterFixture(envFor = () => ({})) {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: {} },
      i18nToPoScript: 'node ./i18n-scripts/slow-exporter.js',
      extraFiles: { 'i18n-scripts/slow-exporter.js': SLOW_EXPORTER_SCRIPT },
    });
    const child = spawn('node', [SCRIPT_PATH, '-v', '4.21', '-s', '258', '-n'], {
      cwd: root,
      env: { ...process.env, ...envFor(root) },
    });
    return { root, child };
  }

  it('cleans up the temporary workspace when interrupted mid-run (slow fixture exporter)', async () => {
    const { child } = buildSlowExporterFixture();
    let workspacePath;
    try {
      workspacePath = await waitForWorkspaceLine(child);
      await waitForExporterReady(child);
      expect(fs.existsSync(workspacePath)).toBe(true);

      child.kill('SIGINT');
      const exitCode = await new Promise((resolve) => child.on('exit', resolve));

      expect(exitCode).toBe(130);
      expect(fs.existsSync(workspacePath)).toBe(false);
    } finally {
      await killAndWait(child, workspacePath);
    }
  }, 20000);

  it('cleans up the temporary workspace when terminated mid-run (SIGTERM, slow fixture exporter)', async () => {
    const { child } = buildSlowExporterFixture();
    let workspacePath;
    try {
      workspacePath = await waitForWorkspaceLine(child);
      await waitForExporterReady(child);
      expect(fs.existsSync(workspacePath)).toBe(true);

      child.kill('SIGTERM');
      const exitCode = await new Promise((resolve) => child.on('exit', resolve));

      expect(exitCode).toBe(143);
      expect(fs.existsSync(workspacePath)).toBe(false);
    } finally {
      await killAndWait(child, workspacePath);
    }
  }, 20000);

  // The fixture exporter writes a sentinel file 3s after starting; its absence after the
  // test's own window closes proves the descendant was actually killed, not orphaned.
  it('terminates the descendant exporter process on SIGINT instead of leaving it running', async () => {
    const sentinelFileName = 'exporter-survived.txt';
    let sentinelPath;
    const { child } = buildSlowExporterFixture((root) => {
      sentinelPath = path.join(root, sentinelFileName);
      return { SENTINEL_PATH: sentinelPath };
    });
    let workspacePath;
    try {
      workspacePath = await waitForWorkspaceLine(child);
      await waitForExporterReady(child);

      child.kill('SIGINT');
      const exitCode = await new Promise((resolve) => child.on('exit', resolve));
      expect(exitCode).toBe(130);
      expect(fs.existsSync(workspacePath)).toBe(false);

      // Outlive the fixture exporter's 3s sleep to prove it was actually killed.
      await new Promise((resolve) => setTimeout(resolve, 4000));
      expect(fs.existsSync(sentinelPath)).toBe(false);
    } finally {
      await killAndWait(child, workspacePath);
    }
  }, 20000);

  it('escalates to SIGKILL when the descendant exporter ignores the initial signal', async () => {
    const pidSentinelPath = path.join(mkTempRoot(), 'stubborn-exporter.pid');
    const heartbeatPath = path.join(mkTempRoot(), 'stubborn-exporter.heartbeat');
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: {} },
      i18nToPoScript: 'node ./i18n-scripts/stubborn-exporter.js',
      extraFiles: {
        // Ignores signals, forcing SIGKILL escalation; the heartbeat proves it's still
        // executing, unlike kill(pid, 0) which zombie-reaping timing can make unreliable.
        'i18n-scripts/stubborn-exporter.js':
          "const fs = require('fs');\n" +
          'if (process.env.PID_SENTINEL_PATH) fs.writeFileSync(process.env.PID_SENTINEL_PATH, String(process.pid));\n' +
          "process.on('SIGINT', () => {});\n" +
          "process.on('SIGTERM', () => {});\n" +
          "console.log('EXPORTER_READY');\n" +
          'let n = 0;\n' +
          'setInterval(() => {\n' +
          '  n += 1;\n' +
          '  if (process.env.HEARTBEAT_PATH) fs.writeFileSync(process.env.HEARTBEAT_PATH, String(n));\n' +
          '}, 100);\n',
      },
    });

    const child = spawn('node', [SCRIPT_PATH, '-v', '4.21', '-s', '258', '-n'], {
      cwd: root,
      env: { ...process.env, PID_SENTINEL_PATH: pidSentinelPath, HEARTBEAT_PATH: heartbeatPath },
    });
    let descendantPid;
    let workspacePath;
    try {
      workspacePath = await waitForWorkspaceLine(child);
      await waitForExporterReady(child);
      descendantPid = Number(fs.readFileSync(pidSentinelPath, 'utf8'));

      // Wait for proof the descendant is actually executing, not merely spawned, before signaling.
      let sawHeartbeat = false;
      for (let i = 0; i < 50 && !sawHeartbeat; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(100);
        sawHeartbeat = fs.existsSync(heartbeatPath);
      }
      expect(sawHeartbeat).toBe(true);

      child.kill('SIGINT');
      const exitCode = await new Promise((resolve) => child.on('exit', resolve));

      expect(exitCode).toBe(130);
      expect(fs.existsSync(workspacePath)).toBe(false);

      // If the descendant survived, its heartbeat would keep advancing past this point.
      const heartbeatAtExit = fs.readFileSync(heartbeatPath, 'utf8');
      await sleep(1000);
      expect(fs.readFileSync(heartbeatPath, 'utf8')).toBe(heartbeatAtExit);
    } finally {
      // Best-effort: the orchestrator's own escalation should already have done this, but a
      // failed assertion above must never leave a signal-ignoring process running past the test.
      if (descendantPid) {
        try {
          process.kill(descendantPid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
      await killAndWait(child, workspacePath);
    }
  }, 20000);
});

describe('localization.js: --test-email', () => {
  const PENDING_FIXTURE = {
    languages: ['es'],
    catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
  };

  it('rejects a malformed address before doing anything', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const result = runDryRun(root, [
      '-v',
      '4.21',
      '-s',
      '258',
      '-n',
      '--test-email',
      'not-an-email',
    ]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/not a valid email address/);
    expect(result.stdout).not.toMatch(/Workspace:/);
  });

  it('rejects multiple comma-separated recipients', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const result = runDryRun(root, [
      '-v',
      '4.21',
      '-s',
      '258',
      '-n',
      '--test-email',
      'a@example.com,b@example.com',
    ]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/must be a single address/);
  });

  it('rejects an address containing a header-injection newline', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const result = runDryRun(root, [
      '-v',
      '4.21',
      '-s',
      '258',
      '-n',
      '--test-email',
      'a@example.com\nCc: victim@example.com',
    ]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/must not contain newline/);
  });

  it('rejects an explicitly empty --test-email value rather than treating it as absent', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, argsFile } = buildFakeSendmail();

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n', '--test-email', ''], {
      PATH: `${binDir}:${process.env.PATH}`,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--test-email must not be empty/);
    expect(result.stdout).not.toMatch(/Workspace:/);
    expect(fs.existsSync(argsFile)).toBe(false);
  });

  it('rejects an address beginning with a hyphen (sendmail option injection)', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, argsFile } = buildFakeSendmail();

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', '-oQueueDirectory=/tmp'],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/must not begin with a hyphen/);
    expect(result.stdout).not.toMatch(/Workspace:/);
    expect(fs.existsSync(argsFile)).toBe(false);
  });

  it('rejects a repeated --test-email argument instead of silently overwriting it', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, argsFile } = buildFakeSendmail();

    const result = runDryRun(
      root,
      [
        '-v',
        '4.21',
        '-s',
        '258',
        '-n',
        '--test-email',
        'first@example.com',
        '--test-email',
        'second@example.com',
      ],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--test-email may only be given once/);
    expect(result.stdout).not.toMatch(/Workspace:/);
    expect(fs.existsSync(argsFile)).toBe(false);
  });

  it('never attempts to resolve or invoke sendmail when there are no pending translations', () => {
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A' }, es: { a: 'A es' } },
    });
    const { binDir, argsFile } = buildFakeSendmail();

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', 'test@example.com'],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/No pending translations/);
    expect(fs.existsSync(argsFile)).toBe(false);
  });

  it('fails clearly when sendmail cannot be found on PATH', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const noSendmailPath = pathWithoutSendmail();

    // Verify independently of the script's own check: sendmail must be unresolvable.
    expect(() =>
      execFileSync('bash', ['-c', 'command -v sendmail'], { env: { PATH: noSendmailPath } }),
    ).toThrow();

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', 'test@example.com'],
      {
        PATH: noSendmailPath,
      },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/sendmail was not found on PATH/);
    const workspaceMatch = result.stdout.match(/Workspace: (\S+)/);
    if (workspaceMatch) {
      expect(fs.existsSync(workspaceMatch[1])).toBe(false);
    }
  }, 20000);

  it('reports a clear error and cleans up when sendmail submission fails', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, argsFile } = buildFakeSendmail(1);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', 'test@example.com'],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/sendmail failed to submit the test email/);
    expect(fs.existsSync(argsFile)).toBe(true); // sendmail was actually invoked

    const workspaceMatch = result.stdout.match(/Workspace: (\S+)/);
    expect(workspaceMatch).not.toBeNull();
    expect(fs.existsSync(workspaceMatch[1])).toBe(false);
  }, 20000);

  it('submits a correctly-formed test email on success, distinct from confirmed delivery, with no CC/BCC', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, argsFile, stdinFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', 'test@example.com'],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/submitted to sendmail successfully/);
    expect(result.stdout).toMatch(/not confirmed delivery/);

    const args = fs.readFileSync(argsFile, 'utf8').split('\n').filter(Boolean);
    expect(args).toEqual(['-f', 'test@example.com', 'test@example.com']);

    const message = fs.readFileSync(stdinFile, 'utf8');
    expect(message).toMatch(/^From: test@example\.com$/m);
    expect(message).toMatch(/^To: test@example\.com$/m);
    expect(message).toMatch(/^Subject: \[TEST - DRY RUN\] Translation request:/m);
    expect(message).not.toMatch(/^Cc:/m);
    expect(message).not.toMatch(/^Bcc:/m);
    expect(message).not.toMatch(/localization-requests@redhat\.com/);
    expect(message).not.toMatch(/team-observability-ui@redhat\.com/);
    expect(message).toMatch(/no project was created \(dry run\)/);
    expect(message).toMatch(/Languages requested: es/);
  }, 20000);

  it('sends sendmail a message with exactly one trailing newline', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, stdinFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', 'test@example.com'],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).toBe(0);
    const message = fs.readFileSync(stdinFile, 'utf8');
    expect(message.endsWith('\n')).toBe(true);
    expect(message.endsWith('\n\n')).toBe(false);
  }, 20000);

  it('fails clearly when sendmail exits immediately without reading stdin', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir } = buildImmediatelyExitingSendmail(1);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '-n', '--test-email', 'test@example.com'],
      { PATH: `${binDir}:${process.env.PATH}` },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/sendmail failed to submit the test email/);
  }, 20000);

  it('preserves existing no-test-email behavior (no sendmail invocation, no new output)', () => {
    const root = buildFixtureRepo(PENDING_FIXTURE);
    const { binDir, argsFile } = buildFakeSendmail();

    const result = runDryRun(root, ['-v', '4.21', '-s', '258', '-n'], {
      PATH: `${binDir}:${process.env.PATH}`,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/Sending test email/);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);
});

// Replaces the fixture's real memsource-upload-project.js, so --live tests never
// touch the network, real Memsource, or real credentials.
function fakeUploadProjectScript({
  uid = 'fake-uid',
  url,
  languages = { es: ['ns'] },
  exitCode = 0,
  stderrMessage = 'Simulated memsource-upload-project failure',
} = {}) {
  if (exitCode === 0) {
    const result = {
      uid,
      url: url === undefined ? `https://cloud.memsource.com/web/project2/show/${uid}` : url,
      languages,
    };
    return `#!/usr/bin/env node\nconsole.log(${JSON.stringify(JSON.stringify(result))});\n`;
  }
  return (
    `#!/usr/bin/env node\n` +
    `console.error(${JSON.stringify(stderrMessage)});\n` +
    `process.exitCode = ${exitCode};\n`
  );
}

describe('localization.js: --live argument validation', () => {
  const PENDING_FIXTURE = {
    languages: ['es'],
    catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
  };

  it('requires --live-from when --live is given', () => {
    const result = runDryRun(mkTempRoot(), ['-v', '4.21', '-s', '258', '--live'], {
      MEMSOURCE_TOKEN: 'tok',
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live requires --live-from/);
  });

  it('rejects --live-from without --live', () => {
    const result = runDryRun(mkTempRoot(), [
      '-v',
      '4.21',
      '-s',
      '258',
      '--live-from',
      'bot@example.com',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live-from requires --live/);
  });

  it('requires Memsource credentials when --live is given', () => {
    const result = runDryRun(
      mkTempRoot(),
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { MEMSOURCE_TOKEN: '', MEMSOURCE_USERNAME: '', MEMSOURCE_PASSWORD: '' },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live requires Memsource credentials/);
  });

  it('accepts MEMSOURCE_USERNAME/MEMSOURCE_PASSWORD as an alternative to MEMSOURCE_TOKEN', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: { 'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript() },
    });
    const { binDir } = buildFakeSendmail();

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      {
        PATH: `${binDir}:${process.env.PATH}`,
        MEMSOURCE_TOKEN: '',
        MEMSOURCE_USERNAME: 'user',
        MEMSOURCE_PASSWORD: 'pass',
      },
    );
    expect(result.status).toBe(0);
  }, 20000);

  it('rejects an invalid --live-from address using the same validation as --test-email', () => {
    const result = runDryRun(
      mkTempRoot(),
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'not-an-email'],
      { MEMSOURCE_TOKEN: 'tok' },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live-from is not a valid email address/);
  });

  it('rejects --live combined with -n/--dry-run', () => {
    const result = runDryRun(mkTempRoot(), [
      '-v',
      '4.21',
      '-s',
      '258',
      '--live',
      '--live-from',
      'bot@example.com',
      '-n',
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--live cannot be combined with -n\/--dry-run or --test-email/);
  });
});

describe('localization.js: --live execution', () => {
  const PENDING_FIXTURE = {
    languages: ['es'],
    catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
  };

  it('creates a real project and sends the real localization request email on success', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          uid: 'proj-123',
          languages: { es: ['ns'] },
        }),
      },
    });
    const { binDir, argsFile, stdinFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /Created Memsource project: https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-123/,
    );
    expect(result.stdout).toMatch(/Live localization request complete/);

    const args = fs.readFileSync(argsFile, 'utf8').split('\n').filter(Boolean);
    expect(args).toEqual([
      '-f',
      'bot@example.com',
      'localization-requests@redhat.com',
      'team-observability-ui@redhat.com',
    ]);

    const message = fs.readFileSync(stdinFile, 'utf8');
    expect(message).toMatch(/^From: bot@example\.com$/m);
    expect(message).toMatch(/^To: localization-requests@redhat\.com$/m);
    expect(message).toMatch(/^Cc: team-observability-ui@redhat\.com$/m);
    expect(message).toMatch(/^Subject: Translation request:/m);
    expect(message).not.toMatch(/\[TEST - DRY RUN\]/);
    expect(message).not.toMatch(/MEMSOURCE_PROJECT_LINK_PLACEHOLDER/);
    expect(message).toMatch(/https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-123/);
  }, 20000);

  it('fails without sending any email when the upload itself fails', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          exitCode: 1,
          stderrMessage: 'simulated: project name already exists',
        }),
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Memsource upload failed/);
    expect(result.stderr).toMatch(/No localization request email was sent/);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('reports the project URL and manual-recovery instructions when email submission fails after a successful upload', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          uid: 'proj-456',
        }),
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(1);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(fs.existsSync(argsFile)).toBe(true); // sendmail was actually invoked
    expect(result.stderr).toMatch(/sendmail failed to submit the localization request email/);
    expect(result.stderr).toMatch(/The Memsource project was created and fully uploaded:/);
    expect(result.stderr).toMatch(/https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-456/);
    expect(result.stderr).toMatch(/Send the request email manually/);
  }, 20000);

  it('never invokes memsource-upload-project.js or requires credentials in a default dry run', () => {
    // No memsource-upload-project.js override present in this fixture at all.
    const root = buildFixtureRepo(PENDING_FIXTURE);

    const result = runDryRun(root, ['-v', '4.21', '-s', '258'], {
      MEMSOURCE_TOKEN: '',
      MEMSOURCE_USERNAME: '',
      MEMSOURCE_PASSWORD: '',
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Dry run complete/);
  }, 20000);

  it('refuses to send the email when the returned url does not correspond to the returned uid', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          uid: 'proj-real',
          // Same host/path shape, but points at a different project than the uid.
          url: 'https://cloud.memsource.com/web/project2/show/proj-different',
        }),
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/returned url does not.*match the returned uid/s);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('refuses to send the email when the returned uid is malformed', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          uid: '../not-a-real-uid',
          url: 'https://cloud.memsource.com/web/project2/show/../not-a-real-uid',
        }),
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/returned an invalid project/);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('never logs the raw uid/url from an untrustworthy upload response', () => {
    const dummySecret = 'dummy-sensitive-response-DO-NOT-LOG-f3a9c1';
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          // A trailing "!" makes this fail the uid-format check without changing its content.
          uid: `${dummySecret}!`,
          url: `https://cloud.memsource.com/web/project2/show/${dummySecret}!`,
        }),
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/returned an invalid project/);
    expect(result.stdout).not.toContain(dummySecret);
    expect(result.stderr).not.toContain(dummySecret);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('refuses to send the email when the url is missing entirely', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({
          uid: 'proj-real',
          url: null,
        }),
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/returned url does not.*match the returned uid/s);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('refuses to send the email when the upload subprocess prints "null" instead of an object', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': '#!/usr/bin/env node\nconsole.log("null");\n',
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/returned an invalid project/);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('refuses to send the email when the upload subprocess prints a JSON array instead of an object', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js':
          '#!/usr/bin/env node\nconsole.log("[1,2,3]");\n',
      },
    });
    const { binDir, argsFile } = buildFakeSendmail(0);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/returned an invalid project/);
    expect(fs.existsSync(argsFile)).toBe(false);
  }, 20000);

  it('does not crash and preserves the project URL when sendmail exits immediately without reading stdin', () => {
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      extraFiles: {
        'i18n-scripts/memsource-upload-project.js': fakeUploadProjectScript({ uid: 'proj-epipe' }),
      },
    });
    const { binDir } = buildImmediatelyExitingSendmail(1);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      { PATH: `${binDir}:${process.env.PATH}`, MEMSOURCE_TOKEN: 'tok' },
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/sendmail failed to submit the localization request email/);
    expect(result.stderr).toMatch(/The Memsource project was created and fully uploaded:/);
    expect(result.stderr).toMatch(
      /https:\/\/cloud\.memsource\.com\/web\/project2\/show\/proj-epipe/,
    );
    expect(result.stderr).toMatch(/Send the request email manually/);
  }, 20000);
});

describe('localization.js: credential isolation', () => {
  it('exposes all three Memsource credential vars only to the live upload subprocess, never to the exporter or sendmail', () => {
    const credentialSentinel = path.join(mkTempRoot(), 'leaked-creds.txt');
    const uploadCredentialSentinel = path.join(mkTempRoot(), 'upload-creds.txt');
    const sendmailCredentialSentinel = path.join(mkTempRoot(), 'sendmail-creds.txt');
    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: { a: 'A es' } },
      i18nToPoScript: 'node ./i18n-scripts/credential-sentinel-exporter.js',
      extraFiles: {
        // Records whether it saw Memsource credentials, then delegates to the real
        // i18n-to-po.js (copied alongside it) so PO generation still succeeds normally.
        'i18n-scripts/credential-sentinel-exporter.js':
          "const fs = require('fs');\n" +
          "const path = require('path');\n" +
          "const { execFileSync } = require('child_process');\n" +
          `fs.writeFileSync(${JSON.stringify(credentialSentinel)}, ` +
          '[process.env.MEMSOURCE_TOKEN, process.env.MEMSOURCE_USERNAME, ' +
          "process.env.MEMSOURCE_PASSWORD].join(','));\n" +
          "execFileSync('node', [path.join(__dirname, 'i18n-to-po.js'), " +
          "...process.argv.slice(2)], { stdio: 'inherit' });\n",
        'i18n-scripts/memsource-upload-project.js':
          '#!/usr/bin/env node\n' +
          `require('fs').writeFileSync(${JSON.stringify(uploadCredentialSentinel)}, ` +
          '[process.env.MEMSOURCE_TOKEN, process.env.MEMSOURCE_USERNAME, ' +
          "process.env.MEMSOURCE_PASSWORD].join(','));\n" +
          'console.log(JSON.stringify({ uid: "proj-creds", ' +
          'url: "https://cloud.memsource.com/web/project2/show/proj-creds" }));\n',
      },
    });
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-sendmail-creds-'));
    fixtureRoots.push(binDir);
    const argsFile = path.join(binDir, 'args.txt');
    fs.writeFileSync(
      path.join(binDir, 'sendmail'),
      [
        '#!/usr/bin/env bash',
        `printf '%s,%s,%s' "$MEMSOURCE_TOKEN" "$MEMSOURCE_USERNAME" "$MEMSOURCE_PASSWORD" ` +
          `> ${JSON.stringify(sendmailCredentialSentinel)}`,
        `printf '%s\\n' "$@" > ${JSON.stringify(argsFile)}`,
        'cat > /dev/null',
        'exit 0',
        '',
      ].join('\n'),
    );
    fs.chmodSync(path.join(binDir, 'sendmail'), 0o755);

    const result = runDryRun(
      root,
      ['-v', '4.21', '-s', '258', '--live', '--live-from', 'bot@example.com'],
      {
        PATH: `${binDir}:${process.env.PATH}`,
        MEMSOURCE_TOKEN: 'dummy-token-value',
        MEMSOURCE_USERNAME: 'dummy-user',
        MEMSOURCE_PASSWORD: 'dummy-pass',
      },
    );

    expect(result.status).toBe(0);
    expect(fs.existsSync(argsFile)).toBe(true);
    expect(fs.readFileSync(credentialSentinel, 'utf8')).toBe(',,');
    expect(fs.readFileSync(sendmailCredentialSentinel, 'utf8')).toBe(',,');
    expect(fs.readFileSync(uploadCredentialSentinel, 'utf8')).toBe(
      'dummy-token-value,dummy-user,dummy-pass',
    );
  }, 20000);
});

describe('localization.js: workspace isolation', () => {
  it('copies a symlinked locale file as real content, never a symlink pointing outside the workspace', async () => {
    const externalDir = mkTempRoot();
    const externalCatalogPath = path.join(externalDir, 'external-es.json');
    const externalContent = JSON.stringify({});
    fs.writeFileSync(externalCatalogPath, externalContent);

    const root = buildFixtureRepo({
      languages: ['es'],
      catalogs: { en: { a: 'A', b: 'B' }, es: {} },
      i18nToPoScript: 'node ./i18n-scripts/slow-exporter.js',
      extraFiles: { 'i18n-scripts/slow-exporter.js': SLOW_EXPORTER_SCRIPT },
    });
    const catalogPath = path.join(root, 'locales', 'es', 'ns.json');
    fs.rmSync(catalogPath);
    fs.symlinkSync(externalCatalogPath, catalogPath);

    const child = spawn('node', [SCRIPT_PATH, '-v', '4.21', '-s', '258', '-n'], { cwd: root });
    let workspacePath;
    try {
      workspacePath = await waitForWorkspaceLine(child);
      await waitForExporterReady(child);

      const workspaceCatalogPath = path.join(workspacePath, 'web', 'locales', 'es', 'ns.json');
      expect(fs.lstatSync(workspaceCatalogPath).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(workspaceCatalogPath, 'utf8')).toBe(externalContent);

      child.kill('SIGINT');
      await new Promise((resolve) => child.on('exit', resolve));

      expect(fs.existsSync(workspacePath)).toBe(false);
      expect(fs.readFileSync(externalCatalogPath, 'utf8')).toBe(externalContent);
    } finally {
      await killAndWait(child, workspacePath);
    }
  }, 20000);
});
