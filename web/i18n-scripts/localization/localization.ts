/* eslint-disable no-console */
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { computePendingReport } from './check-pending-translations';
import { exportAllPoFiles } from './i18n-to-po';
import { isUsableUid, projectUrl } from './memsource-api';
import { TEMPLATE_UID, run as uploadProject } from './memsource-upload-project';
import { printHumanReadable, validatePoOutput } from './validate-po-output';

const usage =
  'Usage: npm run i18n:localization -- -v <version> -s <sprint> [-n|--dry-run] ' +
  '[--test-email <address>]\n--test-email submits a real message to one address via sendmail.\n' +
  '--live --test-email <address> creates a test project and emails that address only.\n' +
  '--live --live-from <address> creates a production project and emails the request lists.';
const testTemplateUid = 'OautKu5Jcyq0hOLcWUQDU7';
const requestTo = 'localization-requests@redhat.com';
const requestCc = 'team-observability-ui@redhat.com';

type Options = { version: string; sprint: string } & (
  | { mode: 'dry-run'; testEmail?: string }
  | { mode: 'live-test'; testEmail: string }
  | { mode: 'live'; liveFrom: string }
);

export function parseArgs(argv: readonly string[]): Options | undefined {
  if (argv.length === 1 && (argv[0] === '-h' || argv[0] === '--help')) return;

  const seen = new Set<string>();
  let version = '';
  let sprint = '';
  let testEmail: string | undefined;
  let liveFrom: string | undefined;
  const flags = new Set(['--live', '--live-from', '--dry-run', '--test-email', '-v', '-s']);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] === '-n' ? '--dry-run' : argv[i];
    if (!flag || !flags.has(flag)) {
      throw new Error(`Unsupported argument. ${usage}`);
    }
    if (seen.has(flag)) throw new Error(`${flag} may only be given once.`);
    seen.add(flag);
    if (flag === '--dry-run' || flag === '--live') continue;
    const value = argv[++i];
    if (!value || value.startsWith('-')) throw new Error(`${flag} requires a value.`);
    if (flag === '-v') version = value;
    else if (flag === '-s') sprint = value;
    else if (flag === '--live-from') liveFrom = value;
    else testEmail = value;
  }
  if (!version || !sprint) throw new Error(usage);
  if (!/^\d+(\.\d+)+$/.test(version)) throw new Error('Expected a version such as 4.21.');
  if (!/^\d+$/.test(sprint)) throw new Error('Expected a numeric sprint.');
  const live = seen.has('--live');
  if (live && seen.has('--dry-run')) {
    throw new Error('--live cannot be combined with --dry-run.');
  }
  if (liveFrom && testEmail) {
    throw new Error('--live-from cannot be combined with --test-email.');
  }
  if (liveFrom && !live) throw new Error('--live-from requires --live.');
  const address = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  if (liveFrom && !address.test(liveFrom)) {
    throw new Error('--live-from requires a single email address.');
  }
  if (testEmail) {
    if (!address.test(testEmail) || [requestTo, requestCc].includes(testEmail.toLowerCase())) {
      throw new Error('--test-email requires a single address outside the two request lists.');
    }
  }
  if (!live) return { version, sprint, mode: 'dry-run', testEmail };
  if (testEmail) return { version, sprint, mode: 'live-test', testEmail };
  if (liveFrom) return { version, sprint, mode: 'live', liveFrom };
  throw new Error('--live requires either --live-from or --test-email.');
}

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.MEMSOURCE_TOKEN;
  delete env.MEMSOURCE_USERNAME;
  delete env.MEMSOURCE_PASSWORD;
  return env;
}

function currentBranch(webRoot: string): string {
  const branch = execFileSync('git', ['branch', '--show-current'], {
    cwd: webRoot,
    encoding: 'utf8',
    env: childEnv(),
  }).trim();
  if (!branch || /[\r\n]/.test(branch)) throw new Error('Expected a named git branch.');
  return branch;
}

// Resolve the executable before creating a remote project.
function findSendmail(): string {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, 'sendmail');
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next PATH entry.
    }
  }
  throw new Error('sendmail: not found on PATH.');
}

function submitEmail(
  executable: string,
  sender: string,
  recipients: string[],
  message: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-f', sender, ...recipients], {
      env: childEnv(),
      stdio: ['pipe', 'ignore', 'ignore'],
      signal,
      timeout: 30000,
      killSignal: 'SIGKILL',
    });
    let writeFailed = false;
    child.once('error', (error: NodeJS.ErrnoException) => {
      const reason = error.code === 'ENOENT' ? 'not found on PATH' : 'could not submit email';
      reject(new Error(`sendmail: ${reason}.`));
    });
    child.stdin.on('error', () => {
      writeFailed = true;
    });
    child.once('close', (code) => {
      if (code !== 0 || writeFailed) {
        reject(new Error('sendmail failed to submit email.'));
        return;
      }
      resolve();
    });
    child.stdin.end(`${message}\n`);
  });
}

// Snapshot only locale data. Detection and export must see the same catalogs.
function copyLocales(webRoot: string, workspace: string): void {
  fs.cpSync(path.join(webRoot, 'locales'), path.join(workspace, 'locales'), {
    recursive: true,
    filter(source) {
      const stat = fs.lstatSync(source);
      if (!stat.isDirectory() && !stat.isFile()) {
        throw new Error(`Unsupported locale entry: ${source}`);
      }
      return true;
    },
  });
}

export async function runLocalization(
  argv: readonly string[],
  webRoot = path.resolve(__dirname, '../..'),
): Promise<void> {
  const args = parseArgs(argv);
  if (!args) {
    console.log(usage);
    return;
  }

  if (args.mode !== 'dry-run') {
    const { MEMSOURCE_TOKEN, MEMSOURCE_USERNAME, MEMSOURCE_PASSWORD } = process.env;
    if (!MEMSOURCE_TOKEN?.trim() && !(MEMSOURCE_USERNAME?.trim() && MEMSOURCE_PASSWORD?.trim())) {
      throw new Error('--live requires Memsource credentials.');
    }
  }
  const branch = currentBranch(webRoot);
  let recovery = '';
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'localization-'));
  const cleanup = () => {
    try {
      fs.rmSync(workspace, { recursive: true, force: true });
    } catch {
      console.warn(`Could not remove temporary localization directory: ${workspace}`);
    }
  };
  const controller = new AbortController();
  const interrupt = () => {
    if (recovery) console.error(recovery);
    controller.abort();
    cleanup();
    process.exit(130);
  };
  const terminate = () => {
    if (recovery) console.error(recovery);
    controller.abort();
    cleanup();
    process.exit(143);
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    copyLocales(webRoot, workspace);
    const pendingReport = computePendingReport({ webRoot: workspace });
    if (!pendingReport.translationRequired) {
      console.log('No pending translations (0). Nothing to do.');
      return;
    }

    const result = await exportAllPoFiles({ webRoot: workspace });
    if (result.status !== 'created') {
      const reason = result.status === 'failed' ? result.error : result.reason;
      throw new Error(`PO export failed: ${reason}`);
    }
    const poFilesDir = path.join(workspace, 'po-files');
    const validation = validatePoOutput({ poFilesDir, pendingReport });
    printHumanReadable(validation);
    if (!validation.ok) throw new Error('PO validation failed.');

    const { version, sprint } = args;
    const prefix = `[OCP ${version}] UI Localization monitoring-plugin`;
    const name = `${prefix} - Sprint ${sprint}/Branch ${branch}`;
    const testProject = `[TEST] ${name}`;
    const project = args.mode === 'live-test' ? testProject : name;
    const languages = Object.keys(pendingReport.languages).sort();
    const subject = `Translation request: ${project}`;
    const emailBody = (link: string) => `Hi globalization team,

Please translate the attached project for OCP ${version}, sprint ${sprint}:

  ${link}

Languages requested: ${languages.join(' ')}

Thanks!`;
    const request = (link: string) =>
      `To: ${requestTo}\nCc: ${requestCc}\nSubject: ${subject}\n\n${emailBody(link)}`;

    const testMessage = (address: string, label: 'DRY RUN' | 'LIVE', link: string) =>
      `From: ${address}\nTo: ${address}\nSubject: [TEST - ${label}] ${subject}\n\n` +
      emailBody(link);

    if (args.mode !== 'dry-run') {
      const executable = findSendmail();
      recovery = `Check Memsource for "${project}" before retrying. No request email was sent.`;
      console.log(`Uploading project: ${project}`);
      const result = await uploadProject({
        webRoot: workspace,
        poDir: poFilesDir,
        name: project,
        templateUid: args.mode === 'live-test' ? testTemplateUid : TEMPLATE_UID,
      });
      if (result.status === 'no-pending-translations') {
        console.log('No pending translations. No request email sent.');
        return;
      }
      if (
        result.status !== 'uploaded' ||
        !isUsableUid(result.uid, [process.env.MEMSOURCE_TOKEN, process.env.MEMSOURCE_PASSWORD]) ||
        !/^[A-Za-z0-9_-]+$/.test(result.uid) ||
        result.url !== projectUrl(result.uid)
      ) {
        throw new Error(`Invalid upload confirmation. ${recovery}`);
      }

      const sender = args.mode === 'live-test' ? args.testEmail : args.liveFrom;
      const recipients = args.mode === 'live-test' ? [sender] : [requestTo, requestCc];
      const message =
        args.mode === 'live-test'
          ? testMessage(sender, 'LIVE', result.url)
          : `From: ${sender}\n${request(result.url)}`;
      recovery = `Project uploaded: ${result.url}. Check mail before resending manually.`;
      console.log(`Created Memsource project: ${result.url}`);
      console.log(`Sending ${args.mode} email to: ${recipients.join(', ')}`);
      try {
        await submitEmail(executable, sender, recipients, message, controller.signal);
      } catch {
        throw new Error(`sendmail submission failed. ${recovery}\n${message}`);
      }
      const label = args.mode === 'live-test' ? 'Test email' : 'Localization request';
      console.log(`${label} submitted to sendmail. Delivery is unconfirmed.`);
      return;
    }

    const placeholder = '<MEMSOURCE_PROJECT_LINK_PLACEHOLDER - no project was created (dry run)>';
    console.log(`Dry run: ${pendingReport.totalPending} pending translations`);
    if (args.testEmail) {
      console.log(`Live-test project (--live --test-email): ${testProject}`);
      console.log(`Live-test template UID: ${testTemplateUid}`);
      console.log('Production preview (--live --live-from):');
    }
    console.log(`Would create project: ${project}`);
    console.log(`Template UID: ${TEMPLATE_UID}`);
    console.log('Files that would be uploaded:');
    for (const lang of languages) {
      const report = pendingReport.languages[lang];
      if (!report) throw new Error(`Missing report for ${lang}.`);
      const namespaces = Object.keys(report.namespaces).sort();
      for (const ns of namespaces) console.log(`  po-files/${lang}/${ns}.po`);
    }
    console.log('Production email preview (not sent):');
    console.log(request(placeholder));
    if (args.testEmail) {
      const address = args.testEmail;
      const message = testMessage(address, 'DRY RUN', placeholder);
      console.log(`Sending test email only to: ${address}`);
      await submitEmail(findSendmail(), address, [address], message, controller.signal);
      console.log('Test email submitted to sendmail. Delivery is unconfirmed.');
      console.log('Dry run complete. No project created.');
    } else {
      console.log('Dry run complete. No project created or email sent.');
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    cleanup();
  }
}

if (require.main === module) {
  runLocalization(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
