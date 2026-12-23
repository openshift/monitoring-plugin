/* eslint-disable no-console */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { computePendingReport, PendingReport } from './check-pending-translations';
import { isDeepStrictEqual } from 'node:util';
import { renderPo } from './i18n-to-po';
import { validatePoOutput } from './validate-po-output';
import {
  apiLangFor,
  createJob,
  createProjectFromTemplate,
  findProjectByName,
  isUsableUid,
  login,
  projectUrl,
  resolveImportTimeoutMs,
} from './memsource-api';

export const TEMPLATE_UID = 'TuQURYmH0mjIpOgNMAQXh3';

export interface UploadProjectOptions {
  poDir: string;
  name: string;
  templateUid?: string;
  webRoot?: string;
  localesDir?: string;
  languages?: readonly string[];
}

export type UploadProjectResult =
  | { status: 'uploaded'; uid: string; url: string; languages: Record<string, string[]> }
  | { status: 'no-pending-translations' };

interface PlannedUpload {
  lang: string;
  ns: string;
  filePath: string;
}

function buildUploadPlan(pendingReport: PendingReport, poDir: string): PlannedUpload[] {
  const plan: PlannedUpload[] = [];
  for (const [lang, langReport] of Object.entries(pendingReport.languages)) {
    for (const ns of Object.keys(langReport.namespaces)) {
      plan.push({ lang, ns, filePath: path.join(poDir, lang, `${ns}.po`) });
    }
  }
  return plan;
}

function stageFile(filePath: string, stagedPath: string): void {
  if (!fs.lstatSync(path.dirname(filePath)).isDirectory()) {
    throw new Error('Expected a real language directory.');
  }
  const expected = fs.lstatSync(filePath);
  if (!expected.isFile()) throw new Error('Expected a regular PO file.');

  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.dev !== expected.dev ||
      opened.ino !== expected.ino ||
      fs.realpathSync(filePath) !== filePath
    ) {
      throw new Error('PO file changed during staging.');
    }
    fs.writeFileSync(stagedPath, fs.readFileSync(fd), { flag: 'wx' });
  } finally {
    fs.closeSync(fd);
  }
}

function stagePlan(plan: readonly PlannedUpload[], stagingDir: string): PlannedUpload[] {
  return plan.map(({ lang, ns, filePath }) => {
    const stagedPath = path.join(stagingDir, lang, `${ns}.po`);
    fs.mkdirSync(path.dirname(stagedPath), { recursive: true });
    try {
      stageFile(filePath, stagedPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Expected PO file does not exist or could not be staged: ${filePath}: ${message}`,
      );
    }
    return { lang, ns, filePath: stagedPath };
  });
}

function assertNonBlank(value: string, label: string): void {
  if (!value.trim()) {
    throw new Error(`${label} must not be empty or whitespace-only.`);
  }
}

async function verifyStagedFiles(plan: readonly PlannedUpload[], localesDir: string) {
  const { po } = await import('gettext-parser');
  const entries = (content: Buffer) => {
    const { translations } = po.parse(content, { validation: true });
    delete translations['']?.[''];
    return translations;
  };
  for (const { lang, ns, filePath } of plan) {
    const fresh = await renderPo(localesDir, ns, lang);
    if (!isDeepStrictEqual(entries(fs.readFileSync(filePath)), entries(fresh.content))) {
      throw new Error(`Stale PO content for ${lang}/${ns}.po. Regenerate PO files before upload.`);
    }
  }
}

export async function run(options: UploadProjectOptions): Promise<UploadProjectResult> {
  const { poDir, name, templateUid = TEMPLATE_UID, webRoot, localesDir, languages } = options;

  assertNonBlank(name, '--name');
  assertNonBlank(poDir, 'poDir');
  if (!isUsableUid(templateUid)) {
    throw new Error(`Invalid Memsource template uid "${templateUid}".`);
  }
  resolveImportTimeoutMs();

  const root = path.resolve(poDir);
  if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) {
    throw new Error(`--po-dir "${poDir}" does not exist or is not a directory.`);
  }

  const pendingReport = computePendingReport({ webRoot, localesDir, languages });

  if (!pendingReport.translationRequired) {
    return { status: 'no-pending-translations' };
  }

  const uploadPlan = buildUploadPlan(pendingReport, fs.realpathSync(root));
  if (uploadPlan.length === 0) {
    throw new Error(
      'No eligible PO files to upload (0 languages/namespaces in the pending report); ' +
        'aborting before creating a Memsource project.',
    );
  }

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memsource-upload-project-'));
  const cleanup = () => {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      console.warn(`Could not remove temporary upload directory: ${stagingDir}`);
    }
  };
  process.once('exit', cleanup);
  try {
    const stagedPlan = stagePlan(uploadPlan, stagingDir);

    const validation = await validatePoOutput({ poFilesDir: stagingDir, pendingReport });
    if (!validation.ok) {
      throw new Error(
        `PO output under ${poDir} failed validation; aborting before creating any Memsource ` +
          'resources. Re-run validate-po-output directly against this directory for details.',
      );
    }

    await verifyStagedFiles(
      stagedPlan,
      localesDir ?? path.join(webRoot ?? path.resolve(__dirname, '../..'), 'locales'),
    );
    const token = await login();

    const existing = await findProjectByName(token, name);
    if (existing) {
      throw new Error(
        `A Memsource project named "${name}" already exists: ${projectUrl(existing.uid)}. ` +
          'Not reusing or uploading into it - the same name can carry different content ' +
          'across runs. Inspect the existing project in Memsource; if a new project is ' +
          'genuinely needed, rename or delete the existing one there first, then rerun.',
      );
    }

    const project = await createProjectFromTemplate(token, { name, templateUid });

    const uploaded: Record<string, string[]> = {};
    for (const { lang, ns, filePath } of stagedPlan) {
      uploaded[lang] ??= [];
      try {
        // eslint-disable-next-line no-await-in-loop
        await createJob(token, { projectUid: project.uid, apiLang: apiLangFor(lang), filePath });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Upload failed for ${lang}/${ns}.po in Memsource project ${project.uid} ` +
            `(${projectUrl(project.uid)}): ${message}`,
        );
      }
      uploaded[lang].push(ns);
    }

    return {
      status: 'uploaded',
      uid: project.uid,
      url: projectUrl(project.uid),
      languages: uploaded,
    };
  } finally {
    process.off('exit', cleanup);
    cleanup();
  }
}

interface CliArgs {
  help: boolean;
  poDir?: string;
  name?: string;
}

const VALUE_FLAGS = new Set(['--po-dir', '--name']);
const BOOLEAN_FLAGS = new Set(['-h', '--help']);

function looksLikeFlag(value: string | undefined): boolean {
  return typeof value === 'string' && value.length > 1 && value.startsWith('-');
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { help: false };
  const seen = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg !== undefined && BOOLEAN_FLAGS.has(arg)) {
      args.help = true;
      continue;
    }

    const inlineName = arg?.startsWith('--name=') ? arg.slice('--name='.length) : undefined;
    const flag = inlineName === undefined ? arg : '--name';
    if (flag !== undefined && VALUE_FLAGS.has(flag)) {
      if (seen.has(flag)) {
        throw new Error(`${flag} may only be given once.`);
      }
      seen.add(flag);

      const value = inlineName ?? argv[++i];
      if (!value || (inlineName === undefined && looksLikeFlag(value))) {
        throw new Error(`${flag} requires a value.`);
      }
      if (flag === '--po-dir') args.poDir = value;
      else args.name = value;
      continue;
    }

    throw new Error(`Unrecognized argument "${arg}". Use -h for help.`);
  }

  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(
      'Validate, then create a Memsource project from the OCP UI template and upload PO ' +
        'files.\n\n' +
        '--po-dir <path>: directory of already-generated PO files (<po-dir>/<lang>/<ns>.po)\n' +
        '--name <name>:   exact project name (use --name=-release for a leading hyphen)\n\n' +
        'Requires MEMSOURCE_TOKEN, or both MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD.\n',
    );
    return;
  }

  if (!args.poDir || !args.name) {
    throw new Error('--po-dir and --name are both required');
  }

  const result = await run({ poDir: args.poDir, name: args.name });
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  main().catch((e) => {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`memsource-upload-project failed: ${message}`);
    process.exitCode = 1;
  });
}
