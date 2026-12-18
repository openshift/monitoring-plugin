#!/usr/bin/env node
/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Detects pending translations, generates PO files in an isolated temporary workspace,
// and validates them against the detection report. Run from the "web" directory.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { computePendingReport } = require('./check-pending-translations');
const { validatePoOutput, printHumanReadable } = require('./validate-po-output');

const PLUGIN_NAME = 'monitoring-plugin';

function usage() {
  return `Usage: i18n-scripts/localization.js -v <version> -s <sprint> [-n|--dry-run]
                                     [--test-email <address>]
       i18n-scripts/localization.js -v <version> -s <sprint> --live --live-from <address>

Run the localization workflow: detect pending translations, generate PO files in
an isolated temporary workspace, and validate them against the detection report.
Run from the "web" directory, like the other i18n-scripts.

Dry-run is the default: it previews the Memsource project/upload and the
localization request email, with no Memsource API calls, authentication, or
(unless --test-email is given) email sending performed.

  -v <version>          OCP version, dot-separated numbers (e.g. 4.21), used in
                         the Memsource project name
  -s <sprint>            Sprint number, a plain integer (e.g. 258), used in
                         the Memsource project name
  -n, --dry-run          Explicitly request a dry run (this is already the
                         default; accepted for explicitness in scripts/docs)
  --live                 Create a real Memsource project from the validated PO
                         files and send the real localization request email.
                         Requires --live-from and Memsource credentials (see
                         README.md). Cannot be combined with -n/--dry-run or
                         --test-email.
  --live-from <address>  Required with --live: the "From" address used to send
                         the real localization request email. Never inferred or
                         defaulted - always explicit.
  --test-email <address> Optional: after a successful dry run, send the preview
                         email's exact content to this single address via
                         sendmail, with both From and To set to it (never to the
                         globalization team, never with Cc/Bcc). The subject is
                         prefixed with "[TEST - DRY RUN]". A successful sendmail
                         exit code confirms local submission only, not that the
                         message was actually delivered.
  -h                     Show this help

Prerequisites: node, npm, git. sendmail is required for --test-email or --live.
`;
}

// Shared by --test-email and --live-from: both are single email addresses with the
// same injection/format risks, so the checks live in one place rather than twice.
function validateEmailArg(value, label) {
  if (!value) {
    fail(`Error: ${label} must not be empty.`);
  }
  if (value.includes('\n') || value.includes('\r')) {
    fail(`Error: ${label} must not contain newline characters.`);
  }
  if (value.includes(',') || value.includes(';') || value.includes(' ')) {
    fail(`Error: ${label} must be a single address (no commas, semicolons, or spaces).`);
  }
  if (value.startsWith('-')) {
    fail(`Error: ${label} must not begin with a hyphen (got: '${value}').`);
  }
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) {
    fail(`Error: ${label} is not a valid email address: '${value}'.`);
  }
}

// Safe to call at any point - the registered exit handler cleans up the workspace if one exists.
function fail(message) {
  console.error(message);
  process.exit(1);
}

function commandExists(name) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return dirs.some((dir) => {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
}

const CREDENTIAL_ENV_KEYS = ['MEMSOURCE_TOKEN', 'MEMSOURCE_USERNAME', 'MEMSOURCE_PASSWORD'];

// Only the Memsource upload subprocess needs these; every other child (git, export-pos.sh,
// sendmail) gets an environment with them stripped, even though it already inherits the rest.
function envWithoutCredentials() {
  const env = { ...process.env };
  for (const key of CREDENTIAL_ENV_KEYS) delete env[key];
  return env;
}

// Shared by the live and dry-run paths; only the project-link line differs between them.
function buildEmailBody(version, sprint, projectLine, targetLanguages) {
  return `Hi globalization team,

Please translate the attached project for OCP ${version}, sprint ${sprint}:

  ${projectLine}

Languages requested: ${targetLanguages}

Thanks!`;
}

function parseArgs(argv) {
  const args = {
    version: '',
    sprint: '',
    dryRunGiven: false,
    liveGiven: false,
    liveFrom: '',
    liveFromGiven: false,
    testEmail: '',
    testEmailGiven: false,
  };

  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    switch (arg) {
      case '-v':
        if (i + 1 >= argv.length) fail('Error: -v requires a value.');
        args.version = argv[i + 1];
        i += 2;
        break;
      case '-s':
        if (i + 1 >= argv.length) fail('Error: -s requires a value.');
        args.sprint = argv[i + 1];
        i += 2;
        break;
      case '-n':
      case '--dry-run':
        args.dryRunGiven = true;
        i += 1;
        break;
      case '--live':
        args.liveGiven = true;
        i += 1;
        break;
      case '--live-from':
        if (i + 1 >= argv.length) fail('Error: --live-from requires a value.');
        if (args.liveFromGiven) fail('Error: --live-from may only be given once.');
        args.liveFrom = argv[i + 1];
        args.liveFromGiven = true;
        i += 2;
        break;
      case '--test-email':
        if (i + 1 >= argv.length) fail('Error: --test-email requires a value.');
        if (args.testEmailGiven) fail('Error: --test-email may only be given once.');
        args.testEmail = argv[i + 1];
        args.testEmailGiven = true;
        i += 2;
        break;
      case '-h':
        console.log(usage());
        process.exit(0);
        break;
      default:
        console.error(usage());
        process.exit(1);
    }
  }

  if (!args.version || !args.sprint) {
    fail('Error: -v <version> and -s <sprint> are required.' + '\n' + usage());
  }
  if (!/^[0-9]+(\.[0-9]+)+$/.test(args.version)) {
    fail(`Error: -v <version> must look like '4.21' (got: '${args.version}').`);
  }
  if (!/^[0-9]+$/.test(args.sprint)) {
    fail(`Error: -s <sprint> must be a plain number (got: '${args.sprint}').`);
  }

  // Validate --live's prerequisites up front, before any side effects happen.
  if (args.liveGiven) {
    if (args.dryRunGiven || args.testEmailGiven) {
      fail('Error: --live cannot be combined with -n/--dry-run or --test-email.');
    }
    if (!args.liveFromGiven) {
      fail(
        'Error: --live requires --live-from <address> (the sender for the real\n' +
          'localization request email). There is no default or inferred sender.',
      );
    }
    const hasToken = Boolean(process.env.MEMSOURCE_TOKEN);
    const hasUserPass =
      Boolean(process.env.MEMSOURCE_USERNAME) && Boolean(process.env.MEMSOURCE_PASSWORD);
    if (!hasToken && !hasUserPass) {
      fail(
        'Error: --live requires Memsource credentials: set MEMSOURCE_TOKEN, or both\n' +
          'MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD (see README.md).',
      );
    }
  } else if (args.liveFromGiven) {
    fail('Error: --live-from requires --live.');
  }

  if (args.testEmailGiven) validateEmailArg(args.testEmail, '--test-email');
  if (args.liveFromGiven) validateEmailArg(args.liveFrom, '--live-from');

  return args;
}

// --- Subprocess tracking: only one subprocess runs at a time (steps are sequential), so the
// pid of the most recently spawned one is enough to find and terminate its process group.
let activeChildPid = null;
let interrupted = false;
let workspaceDir = null;

function cleanupWorkspace() {
  if (workspaceDir && fs.existsSync(workspaceDir)) {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
}
process.on('exit', cleanupWorkspace);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Signal 0 sends nothing; it only checks whether the group's leader pid still exists.
function processGroupAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Polls actual process-group liveness: the tracked child's own 'close' event fires once
// export-pos.sh exits, even while its still-detached npm/node descendants linger.
async function waitForGroupExit(pid, timeoutMs, pollMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processGroupAlive(pid)) return true;
    // eslint-disable-next-line no-await-in-loop
    await sleep(pollMs);
  }
  return !processGroupAlive(pid);
}

// Kills the most recently spawned subprocess's whole process group (detached) - a surviving
// descendant keeps the group alive even after that process itself has already exited.
async function killActiveChild(signal) {
  const pid = activeChildPid;
  if (!pid || !processGroupAlive(pid)) return;
  try {
    process.kill(-pid, signal);
  } catch {
    return; // group is already gone
  }

  if (await waitForGroupExit(pid, 2000)) return;

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    return; // group exited between the check above and this call
  }
  if (!(await waitForGroupExit(pid, 1000))) {
    console.error(`Warning: process group ${pid} did not exit after SIGKILL.`);
  }
}

async function handleTerminationSignal(signal, exitCode) {
  if (interrupted) return;
  interrupted = true;
  await killActiveChild(signal);
  process.exit(exitCode);
}
process.on('SIGINT', () => handleTerminationSignal('SIGINT', 130));
process.on('SIGTERM', () => handleTerminationSignal('SIGTERM', 143));

// Runs a subprocess asynchronously (never execFileSync/spawnSync) so SIGINT/SIGTERM are
// handled promptly instead of only after the child happens to exit on its own.
function runChild(command, args, { cwd, stdio, input, env } = {}) {
  return new Promise((resolve, reject) => {
    if (interrupted) {
      reject(new Error('interrupted'));
      return;
    }
    const child = spawn(command, args, { cwd, stdio, env, detached: true });
    activeChildPid = child.pid;
    let stdout = '';
    let stdinFailed = false;
    if (stdio[1] === 'pipe') {
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
    }
    if (input !== undefined) {
      // A child that exits before/while we write (e.g. a fake sendmail) can EPIPE the write;
      // treat that as a failed submission instead of crashing or reporting a false success.
      child.stdin.on('error', () => {
        stdinFailed = true;
      });
      child.stdin.write(input);
      child.stdin.end();
    }
    child.on('error', (err) => {
      reject(err);
    });
    child.on('close', (code) => {
      resolve({ code: stdinFailed ? 1 : code, stdout });
    });
  });
}

function listPoFiles(poFilesDir) {
  return fs
    .readdirSync(poFilesDir, { recursive: true })
    .filter((entry) => entry.endsWith('.po') && fs.statSync(path.join(poFilesDir, entry)).isFile())
    .sort();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  for (const tool of ['npm', 'git']) {
    if (!commandExists(tool)) {
      fail(`Error: required tool '${tool}' not found on PATH.`);
    }
  }

  if (args.testEmailGiven || args.liveGiven) {
    if (!commandExists('sendmail')) {
      fail('Error: sendmail was not found on PATH (required for --test-email/--live).');
    }
  }

  if (!fs.existsSync('./i18n-scripts/check-pending-translations.js')) {
    fail("Error: run this script from the 'web' directory.");
  }

  // Captured here, before the temporary workspace (which has no .git of its own) exists.
  const repoRoot = process.cwd();
  let branchResult;
  try {
    branchResult = await runChild('git', ['branch', '--show-current'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: envWithoutCredentials(),
    });
  } catch (err) {
    if (interrupted) return;
    fail(`Error: could not run git: ${err.message}`);
  }
  if (interrupted) return;
  if (branchResult.code !== 0) {
    fail(`Error: 'git branch --show-current' failed (exit code ${branchResult.code}).`);
  }
  const branch = branchResult.stdout.trim();

  if (!branch) {
    fail(
      'Error: could not determine the current git branch (detached HEAD?).\n' +
        'Check out a branch before running this script.',
    );
  }

  console.log('=== Step 1: Checking pending translations ===');
  let pendingReport;
  try {
    // require()'s default __dirname-based paths would point at this file's own real
    // location, not cwd - pass cwd-relative paths explicitly (as fixtures expect).
    pendingReport = computePendingReport({
      webRoot: repoRoot,
      languagesShPath: path.join(repoRoot, 'i18n-scripts', 'languages.sh'),
    });
  } catch (err) {
    console.error(`check-pending-translations failed: ${err.message}`);
    fail('Error: pending-translation detection failed.');
  }

  const totalPending = pendingReport.totalPending;
  const langCount = Object.keys(pendingReport.languages).length;

  if (!pendingReport.translationRequired) {
    console.log(`No pending translations (${totalPending}). Nothing to do.`);
    process.exit(0);
  }

  console.log(`Pending translations found: ${totalPending} across ${langCount} language(s).`);

  console.log('');
  console.log(
    '=== Step 2: Generating PO files in an isolated workspace (repository untouched) ===',
  );
  workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'localization-'));
  console.log(`Workspace: ${workspaceDir}`);

  const workspaceWeb = path.join(workspaceDir, 'web');
  fs.mkdirSync(workspaceWeb, { recursive: true });
  // dereference avoids copying symlinks that could point writes/deletes outside the workspace;
  // filter forces the JS copy path, since Node's native one ignores dereference for nested links.
  const copyOpts = { recursive: true, dereference: true, filter: () => true };
  fs.cpSync('./i18n-scripts', path.join(workspaceWeb, 'i18n-scripts'), copyOpts);
  fs.cpSync('./locales', path.join(workspaceWeb, 'locales'), copyOpts);
  fs.copyFileSync('./package.json', path.join(workspaceWeb, 'package.json'));
  // Intentionally a real symlink (not copied/dereferenced): node_modules is large and
  // read-only for this run's purposes, so sharing it is safe and avoids a costly copy.
  fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(workspaceWeb, 'node_modules'));

  let exportResult;
  try {
    exportResult = await runChild('./i18n-scripts/export-pos.sh', [], {
      cwd: workspaceWeb,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: envWithoutCredentials(),
    });
  } catch (err) {
    if (interrupted) return;
    fail(`Error: could not run export-pos.sh: ${err.message}`);
  }
  // Checked before fail() so a kill triggered by our own SIGINT/SIGTERM handler (which
  // makes the child exit non-zero) can't win the race and report exit code 1 instead.
  if (interrupted) return;
  if (exportResult.code !== 0) {
    fail('Error: PO export pipeline failed.');
  }

  console.log('');
  console.log('=== Step 3: Validating generated PO files against the detection report ===');
  const poFilesDir = path.join(workspaceWeb, 'po-files');
  let validation;
  try {
    validation = validatePoOutput({ poFilesDir, pendingReport });
  } catch (err) {
    console.error(`validate-po-output failed: ${err.message}`);
    fail('Error: PO validation failed (see above). Aborting dry run.');
  }
  printHumanReadable(validation);
  if (!validation.ok) {
    fail('Error: PO validation failed (see above). Aborting dry run.');
  }

  const projectName =
    `[OCP ${args.version}] UI Localization ${PLUGIN_NAME} - ` +
    `Sprint ${args.sprint}/Branch ${branch}`;
  // Object.keys() doesn't guarantee alphabetical order; sort explicitly for stable output.
  const targetLanguages = Object.keys(pendingReport.languages).sort().join(' ');

  if (args.liveGiven) {
    console.log('');
    console.log('=== Step 4: Creating Memsource project and uploading PO files ===');
    let uploadResult;
    try {
      // No env override here: this is the one subprocess that needs the Memsource
      // credentials, so it gets the full inherited environment, unlike every other child.
      uploadResult = await runChild(
        'node',
        [
          './i18n-scripts/memsource-upload-project.js',
          '--po-dir',
          'po-files',
          '--name',
          projectName,
        ],
        { cwd: workspaceWeb, stdio: ['ignore', 'pipe', 'inherit'] },
      );
    } catch {
      uploadResult = { code: 1, stdout: '' };
    }
    if (interrupted) return;
    if (uploadResult.code !== 0) {
      fail('Error: Memsource upload failed (see above). No localization request email was sent.');
    }

    let parsed;
    try {
      parsed = JSON.parse(uploadResult.stdout);
    } catch {
      parsed = null;
    }
    // Guards against valid-but-unusable JSON (null, an array, a primitive): only a plain
    // object can safely be probed for .uid/.url below.
    const projectResult =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    const projectUid = typeof projectResult.uid === 'string' ? projectResult.uid : '';
    const projectUrl = typeof projectResult.url === 'string' ? projectResult.url : '';

    if (!projectUid || !/^[A-Za-z0-9_-]+$/.test(projectUid)) {
      fail(
        'Error: Memsource upload reported success but returned an invalid project uid.\n' +
          `Check the Memsource project named "${projectName}" manually.`,
      );
    }

    // The url must exactly correspond to the uid (not merely share its prefix) - a
    // mismatch means the response can't be trusted enough to email out.
    const expectedProjectUrl = `https://cloud.memsource.com/web/project2/show/${projectUid}`;
    if (projectUrl !== expectedProjectUrl) {
      fail(
        'Error: Memsource upload reported success but the returned url does not match ' +
          `the returned uid.\nCheck the Memsource project named "${projectName}" manually.`,
      );
    }

    console.log(`Created Memsource project: ${projectUrl}`);

    const liveEmailBody = buildEmailBody(args.version, args.sprint, projectUrl, targetLanguages);

    console.log('');
    console.log('=== Step 5: Sending the localization request email ===');
    const liveMessage = `From: ${args.liveFrom}
To: localization-requests@redhat.com
Cc: team-observability-ui@redhat.com
Subject: Translation request: ${projectName}

${liveEmailBody}`;

    let sendResult;
    try {
      sendResult = await runChild(
        'sendmail',
        [
          '-f',
          args.liveFrom,
          'localization-requests@redhat.com',
          'team-observability-ui@redhat.com',
        ],
        {
          stdio: ['pipe', 'inherit', 'inherit'],
          // sendmail expects a trailing newline after the message body, like `echo` provided it.
          input: `${liveMessage}\n`,
          env: envWithoutCredentials(),
        },
      );
    } catch {
      sendResult = { code: 1 };
    }
    if (interrupted) return;

    if (sendResult.code === 0) {
      console.log('Localization request email submitted to sendmail successfully.');
      console.log(
        "This confirms local submission only, not confirmed delivery to the recipients' mailboxes.",
      );
    } else {
      console.error('Error: sendmail failed to submit the localization request email.');
      console.error(`The Memsource project was created and fully uploaded: ${projectUrl}`);
      console.error('Send the request email manually:');
      console.error(liveMessage);
      process.exit(1);
    }

    console.log('');
    console.log('=== Live localization request complete ===');
    process.exit(0);
  }

  console.log('');
  console.log('=== Step 4: Memsource upload preview (no credentials, no API calls) ===');
  // Resolved relative to cwd (not __dirname) so a fixture root's own override is the one read.
  let templateUid;
  try {
    ({ TEMPLATE_UID: templateUid } = require(
      path.resolve('./i18n-scripts/memsource-upload-project'),
    ));
    if (typeof templateUid !== 'string' || !/^[A-Za-z0-9_-]+$/.test(templateUid)) {
      const got = JSON.stringify(templateUid);
      throw new Error(`memsource-upload-project.js exported an invalid template uid: ${got}`);
    }
  } catch (err) {
    console.error(err.message);
    fail('Error: could not load the Memsource template UID from memsource-upload-project.js.');
  }

  console.log('Would create project:');
  console.log(`  Name: ${projectName}`);
  console.log(`  Template UID: ${templateUid}`);
  console.log(`Target languages: ${targetLanguages}`);
  console.log('Files that would be uploaded:');
  for (const relFile of listPoFiles(poFilesDir)) {
    console.log(`  po-files/${relFile}`);
  }

  const emailBody = buildEmailBody(
    args.version,
    args.sprint,
    '<MEMSOURCE_PROJECT_LINK_PLACEHOLDER - no project was created (dry run)>',
    targetLanguages,
  );

  console.log('');
  console.log('=== Step 5: Localization request email preview ===');
  console.log(`To: localization-requests@redhat.com
Cc: team-observability-ui@redhat.com
Subject: Translation request: ${projectName}

${emailBody}`);

  if (args.testEmailGiven) {
    console.log('');
    console.log('=== Step 6: Sending test email via sendmail (not to the globalization team) ===');
    const testSubject = `[TEST - DRY RUN] Translation request: ${projectName}`;
    const testMessage = `From: ${args.testEmail}
To: ${args.testEmail}
Subject: ${testSubject}

${emailBody}`;

    let sendResult;
    try {
      sendResult = await runChild('sendmail', ['-f', args.testEmail, args.testEmail], {
        stdio: ['pipe', 'inherit', 'inherit'],
        // sendmail expects a trailing newline after the message body, like `echo` provided it.
        input: `${testMessage}\n`,
        env: envWithoutCredentials(),
      });
    } catch {
      sendResult = { code: 1 };
    }
    if (interrupted) return;

    if (sendResult.code === 0) {
      console.log(`Test email submitted to sendmail successfully for ${args.testEmail}.`);
      console.log(
        "This confirms local submission only, not confirmed delivery to the recipient's mailbox.",
      );
    } else {
      fail('Error: sendmail failed to submit the test email.');
    }
  }

  console.log('');
  console.log('=== Dry run complete ===');
  console.log(
    'Temporary workspace will be removed. No files were created, modified, or removed in the repository.',
  );
}

main().catch((err) => {
  if (interrupted) return;
  console.error(`localization failed: ${err.message}`);
  process.exitCode = 1;
});
