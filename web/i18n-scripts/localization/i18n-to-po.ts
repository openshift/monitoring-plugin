/* eslint-disable no-console */

import * as fs from 'fs';
import * as path from 'path';
import {
  hasOwn,
  LANGUAGE_CODE_PATTERN,
  NAMESPACE_PATTERN,
  readCatalogFile,
  TranslationCatalog,
  validateLanguages,
} from './check-pending-translations';
import { LANGUAGES, localeDirFor } from './languages';
import { countPoFile } from './validate-po-output';

export interface ProcessFileOptions {
  webRoot?: string;
}

export interface ExportAllOptions {
  webRoot?: string;
  languages?: readonly string[];
}

export type ProcessFileResult =
  | { status: 'created' }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: string };

interface CliArgs {
  help: boolean;
  files: string[];
  language?: string;
}

export function buildTemplateCatalog(
  englishCatalog: TranslationCatalog,
  existingCatalog: TranslationCatalog | null,
): TranslationCatalog {
  const template: TranslationCatalog = Object.create(null);
  for (const key of Object.keys(englishCatalog)) {
    template[key] =
      existingCatalog && hasOwn(existingCatalog, key) ? (existingCatalog[key] ?? '') : '';
  }
  return template;
}

export async function renderPo(localesDir: string, namespace: string, language: string) {
  const file = `${namespace}.json`;
  const english = readCatalogFile(path.join(localesDir, 'en', file));
  const target = path.join(localesDir, localeDirFor(language), file);
  const template = buildTemplateCatalog(
    english,
    fs.existsSync(target) ? readCatalogFile(target) : null,
  );
  const { i18nextToPo } = await import('i18next-conv');
  const { po } = await import('gettext-parser');
  const content = await i18nextToPo(language, JSON.stringify(template), {
    language,
    foldLength: 0,
    ctxSeparator: '~',
  });
  const parsed = po.parse(content, { validation: true });
  for (const [context, entries] of Object.entries(parsed.translations)) {
    for (const [id, entry] of Object.entries(entries)) {
      if (!id) continue;
      const key = context ? `${id}~${context}` : id;
      const source = english[key];
      if (source !== undefined && source !== id) {
        entry.comments = { ...entry.comments, extracted: `English: ${JSON.stringify(source)}` };
      }
    }
  }
  return {
    content: po.compile(parsed, { foldLength: 0 }),
    expectedTotal: Object.keys(english).length,
    expectedUntranslated: Object.values(template).filter((value) => value === '').length,
  };
}

export async function processFile(
  fileName: string,
  language: string,
  options: ProcessFileOptions = {},
): Promise<ProcessFileResult> {
  if (!NAMESPACE_PATTERN.test(fileName)) {
    return { status: 'failed', error: `Invalid namespace "${fileName}"` };
  }
  if (!LANGUAGE_CODE_PATTERN.test(language)) {
    return { status: 'failed', error: `Invalid language code "${language}"` };
  }

  const webRoot = options.webRoot || path.join(__dirname, '..', '..');
  const i18nFile = path.join(webRoot, 'locales', 'en', `${fileName}.json`);
  const outputDir = path.join(webRoot, 'po-files', language);
  const outputPath = path.join(outputDir, `${path.basename(fileName)}.po`);

  let tmpOutputPath: string | undefined;

  try {
    if (!fs.existsSync(i18nFile)) {
      const reason = `i18n file does not exist: ${i18nFile}`;
      console.warn(reason);
      return { status: 'skipped', reason };
    }

    fs.mkdirSync(outputDir, { recursive: true });
    const { po } = await import('gettext-parser');
    const { content, expectedTotal, expectedUntranslated } = await renderPo(
      path.join(webRoot, 'locales'),
      fileName,
      language,
    );

    tmpOutputPath = path.join(
      outputDir,
      `.${path.basename(fileName)}.po.tmp-${process.pid}-${Date.now()}`,
    );
    fs.writeFileSync(tmpOutputPath, content);

    const poResult = countPoFile(tmpOutputPath, po);

    if (poResult.total !== expectedTotal) {
      throw new Error(
        `PO export for ${fileName}/${language} has ${poResult.total} entries, expected ` +
          `${expectedTotal} English keys. Keys may have been dropped, merged, duplicated, or ` +
          'are not representable by the converter (e.g. "__proto__").',
      );
    }

    if (poResult.untranslated !== expectedUntranslated) {
      throw new Error(
        `PO export for ${fileName}/${language} has ${poResult.untranslated} untranslated ` +
          `entries, expected ${expectedUntranslated} from the template catalog.`,
      );
    }

    fs.renameSync(tmpOutputPath, outputPath);
    tmpOutputPath = undefined;

    console.log(`Created po-files/${language}/${fileName}.po`);
    return { status: 'created' };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Failed to processFile ${fileName}: ${message}`);
    return { status: 'failed', error: message };
  } finally {
    if (tmpOutputPath && fs.existsSync(tmpOutputPath)) {
      fs.unlinkSync(tmpOutputPath);
    }
  }
}

export async function exportAllPoFiles(
  options: ExportAllOptions = {},
): Promise<Exclude<ProcessFileResult, { status: 'skipped' }>> {
  const webRoot = options.webRoot || path.join(__dirname, '..', '..');
  const languages = options.languages ?? LANGUAGES;
  validateLanguages(languages);

  const enDir = path.join(webRoot, 'locales', 'en');
  if (!fs.existsSync(enDir)) {
    throw new Error(`English locale directory not found: ${enDir}`);
  }

  const namespaceFiles = fs
    .readdirSync(enDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  if (namespaceFiles.length === 0) {
    throw new Error(`No English namespace files (*.json) found in ${enDir}`);
  }

  const namespaces = namespaceFiles.map((f) => path.basename(f, '.json'));
  for (const namespace of namespaces) {
    if (!NAMESPACE_PATTERN.test(namespace)) {
      throw new Error(`Invalid namespace "${namespace}" discovered in ${enDir}`);
    }
  }

  for (const namespace of namespaces) {
    for (const language of languages) {
      const result = await processFile(namespace, language, { webRoot });

      if (result.status !== 'created') {
        const detail = result.status === 'failed' ? result.error : result.reason;
        return { status: 'failed', error: `${namespace}/${language}: ${detail}` };
      }
    }
  }

  return { status: 'created' };
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { help: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      args.help = true;
      continue;
    }
    if (arg?.startsWith('--files=')) {
      const file = arg.slice('--files='.length);
      if (!file) throw new Error('--files requires a value.');
      args.files.push(file);
      continue;
    }
    if (arg !== '-f' && arg !== '--files' && arg !== '-l' && arg !== '--language') {
      throw new Error('Unrecognized argument. Use -h for help.');
    }
    const value = argv[++i];
    if (!value || value.startsWith('-')) throw new Error(`${arg} requires a value.`);
    if (arg === '-f' || arg === '--files') {
      args.files.push(value);
    } else {
      if (args.language) throw new Error('Specify the language only once.');
      args.language = value;
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log("-h: help\n-l: language (i.e. 'ja')\n-f: file name to convert (i.e. 'nav')");
    return;
  }

  if (args.files.length === 0 || !args.language) {
    console.log('Invalid arguments. Use -h for help.');
    process.exitCode = 1;
    return;
  }

  if (!LANGUAGE_CODE_PATTERN.test(args.language)) {
    console.log(`Invalid -l/--language "${args.language}". Use -h for help.`);
    process.exitCode = 1;
    return;
  }

  for (const fileName of args.files) {
    if (!NAMESPACE_PATTERN.test(fileName)) {
      console.log(`Invalid -f/--files "${fileName}". Use -h for help.`);
      process.exitCode = 1;
      return;
    }
  }

  for (const fileName of args.files) {
    const result = await processFile(fileName, args.language);
    if (result.status !== 'created') {
      process.exitCode = 1;
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`i18n-to-po failed: ${message}`);
    process.exitCode = 1;
  });
}
