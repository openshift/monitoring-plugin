/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Integration tests for memsource-upload.sh: each test builds a small, isolated
// fixture "web" directory (its own git repo, the real export-pos.sh/i18n-to-po.js
// copied in unmodified, the real node_modules symlinked in) and runs the real script
// against it as a subprocess. The real repository is never used as the cwd, and the
// real memsource-upload-project.js (which would make real Memsource API calls) is
// always replaced with a fake one that records its own invocation - the same
// technique localization.spec.js uses for its own --live tests.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPT_PATH = path.join(__dirname, 'memsource-upload.sh');
const REAL_NODE_MODULES = path.join(__dirname, '..', 'node_modules');
const REAL_SCRIPT_FILES = ['export-pos.sh', 'i18n-to-po.js', 'validate-po-output.js'];

const fixtureRoots = [];

function mkTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-upload-'));
  fixtureRoots.push(root);
  return root;
}

afterEach(() => {
  while (fixtureRoots.length > 0) {
    fs.rmSync(fixtureRoots.pop(), { recursive: true, force: true });
  }
});

function buildFixtureRoot() {
  const root = mkTempRoot();
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['checkout', '-q', '-b', 'test-branch'], { cwd: root });
  return root;
}

// catalogs: { en: {...}, <langDir>: {...}, ... } - one flat namespace file per language,
// consumed by the real export-pos.sh/i18n-to-po.js so the generated po-files/ directory
// is the genuine output of the real exporter, not a hand-built fixture.
// uploadProjectScript: fake memsource-upload-project.js content (see
// buildFakeUploadProjectScript below) - stands in for the real orchestrator so these
// tests never make a real Memsource API call.
function buildFixtureRepo({ languages, catalogs, namespaceFile = 'ns.json', uploadProjectScript }) {
  const root = buildFixtureRoot();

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
  fs.writeFileSync(path.join(i18nScriptsDir, 'memsource-upload-project.js'), uploadProjectScript);
  fs.chmodSync(path.join(i18nScriptsDir, 'memsource-upload-project.js'), 0o755);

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
      name: 'memsource-upload-fixture',
      scripts: { 'i18n:to-po': 'node ./i18n-scripts/i18n-to-po.js' },
    }),
  );

  fs.symlinkSync(REAL_NODE_MODULES, path.join(root, 'node_modules'));

  return root;
}

// Fakes memsource-upload-project.js: records the argv it was invoked with to argsFile
// (as JSON) so tests can assert on project-name/po-dir forwarding, then either prints a
// JSON result on stdout (matching the real orchestrator's --json output convention) or
// fails, exactly like fakeUploadProjectScript in localization.spec.js.
function buildFakeUploadProjectScript({
  argsFile,
  uid = 'fake-uid',
  url,
  languages = { es: ['ns'] },
  exitCode = 0,
  stderrMessage = 'Simulated memsource-upload-project failure',
  rawStdout,
} = {}) {
  const recordArgs =
    `require('fs').writeFileSync(${JSON.stringify(argsFile)}, ` +
    `JSON.stringify(process.argv.slice(2)));\n`;

  if (rawStdout !== undefined) {
    return `#!/usr/bin/env node\n${recordArgs}console.log(${JSON.stringify(rawStdout)});\n`;
  }
  if (exitCode === 0) {
    const result = {
      uid,
      url: url === undefined ? `https://cloud.memsource.com/web/project2/show/${uid}` : url,
      languages,
    };
    return (
      `#!/usr/bin/env node\n${recordArgs}` +
      `console.log(${JSON.stringify(JSON.stringify(result))});\n`
    );
  }
  return (
    `#!/usr/bin/env node\n${recordArgs}` +
    `console.error(${JSON.stringify(stderrMessage)});\n` +
    `process.exitCode = ${exitCode};\n`
  );
}

function run(root, args) {
  return spawnSync('bash', [SCRIPT_PATH, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 20000,
  });
}

const PENDING_FIXTURE = {
  languages: ['es'],
  catalogs: { en: { a: 'A', b: 'B' } },
};

describe('memsource-upload.sh: pre-existing po-files/ guard', () => {
  it('refuses to run, without touching it, when po-files/ already exists', () => {
    const root = buildFixtureRoot();
    const poFilesDir = path.join(root, 'po-files');
    fs.mkdirSync(poFilesDir);
    const sentinel = path.join(poFilesDir, 'pre-existing.txt');
    fs.writeFileSync(sentinel, 'not generated by this run');

    const result = spawnSync('bash', [SCRIPT_PATH, '-v', '4.21', '-s', '258'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/po-files\/ already exists/);
    expect(fs.existsSync(sentinel)).toBe(true); // left untouched, never deleted
  });
});

describe('memsource-upload.sh: successful upload via the shared orchestrator', () => {
  it('exports PO files, forwards them to memsource-upload-project.js, prints the project URL, and cleans up po-files/', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        uid: 'proj-789',
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    expect(result.status).toBe(0);

    // Correct forwarding of project name and PO directory: the shared orchestrator is
    // invoked with exactly the PO directory this script generates and the exact
    // project name format the manual workflow has always used.
    const forwardedArgs = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
    expect(forwardedArgs).toEqual([
      '--po-dir',
      'po-files',
      '--name',
      '[OCP 4.21] UI Localization monitoring-plugin - Sprint 258/Branch test-branch',
    ]);

    // Correct project URL extraction and existing output format - unchanged from
    // before this script was migrated to the REST-backed orchestrator.
    const expectedName =
      '[OCP 4.21] UI Localization monitoring-plugin - Sprint 258/Branch test-branch';
    const expectedUrl = 'https://cloud.memsource.com/web/project2/show/proj-789';
    const lines = result.stdout.split('\n');
    expect(lines).toContain('Exporting PO files');
    expect(lines).toContain('Exported all PO files');
    expect(lines).toContain(`Validating PO files and creating Memsource project "${expectedName}"`);
    expect(lines).toContain(`Uploaded PO files to Memsource: ${expectedUrl}`);
    // Output order matches the script's own step order.
    const exportedIdx = result.stdout.indexOf('Exported all PO files');
    const uploadedIdx = result.stdout.indexOf('Uploaded PO files to Memsource');
    expect(exportedIdx).toBeGreaterThan(-1);
    expect(uploadedIdx).toBeGreaterThan(exportedIdx);

    // Successful PO directory cleanup.
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(false);
  }, 20000);
});

describe('memsource-upload.sh: uploader failure', () => {
  it('propagates the failure, exits non-zero, and leaves po-files/ in place for investigation', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        exitCode: 1,
        stderrMessage: 'simulated: project name already exists',
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/simulated: project name already exists/);
    expect(result.stdout).not.toMatch(/Uploaded PO files to Memsource/);
    // The orchestrator was actually invoked (not skipped) before the failure.
    expect(fs.existsSync(argsFile)).toBe(true);
    // Not cleaned up: a failed run's po-files/ is left for a human to inspect, and the
    // pre-existing-po-files/ guard (above) means a retry requires looking at it first.
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(true);
  }, 20000);
});

describe('memsource-upload.sh: project uid/url validation', () => {
  function assertRejectedWithoutReportingOrCleanup(root, result) {
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toMatch(/Uploaded PO files to Memsource/);
    expect(result.stderr).toMatch(
      /Refusing to report success or remove po-files\/ without a valid project link/,
    );
    // Not cleaned up: a rejected response is treated the same as any other failure.
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(true);
  }

  it('rejects a response with no uid at all', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        rawStdout: JSON.stringify({ url: 'https://cloud.memsource.com/web/project2/show/x' }),
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    assertRejectedWithoutReportingOrCleanup(root, result);
  }, 20000);

  it('rejects a malformed (non-identifier) uid', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        uid: 'bad uid!',
        url: 'https://cloud.memsource.com/web/project2/show/bad uid!',
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    assertRejectedWithoutReportingOrCleanup(root, result);
  }, 20000);

  it('rejects a url that does not exactly correspond to the uid', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        uid: 'proj-1',
        url: 'https://cloud.memsource.com/web/project2/show/some-other-uid',
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    assertRejectedWithoutReportingOrCleanup(root, result);
  }, 20000);

  it('rejects a response with an empty url', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        uid: 'proj-1',
        url: '',
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    assertRejectedWithoutReportingOrCleanup(root, result);
  }, 20000);
});

describe('memsource-upload.sh: malformed uploader output', () => {
  it('fails rather than reporting a fabricated success when the orchestrator prints invalid JSON', () => {
    const argsFile = path.join(mkTempRoot(), 'args.json');
    const root = buildFixtureRepo({
      ...PENDING_FIXTURE,
      uploadProjectScript: buildFakeUploadProjectScript({
        argsFile,
        rawStdout: 'this is not JSON at all',
      }),
    });

    const result = run(root, ['-v', '4.21', '-s', '258']);

    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toMatch(/Uploaded PO files to Memsource/);
    // Not cleaned up on this failure path either.
    expect(fs.existsSync(path.join(root, 'po-files'))).toBe(true);
  }, 20000);
});
