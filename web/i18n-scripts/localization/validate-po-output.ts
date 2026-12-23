/* eslint-disable no-console */

import * as fs from 'fs';
import * as path from 'path';
import type { GetTextTranslations } from 'gettext-parser';
import {
  LANGUAGE_CODE_PATTERN,
  NAMESPACE_PATTERN,
  NamespaceReport,
} from './check-pending-translations';

export interface PoCount {
  total: number;
  untranslated: number;
}

export type PoValidationNamespace = Pick<NamespaceReport, 'totalKeys' | 'pending'>;

export interface PoValidationReport {
  languages: Record<string, { namespaces: Record<string, PoValidationNamespace> }>;
}

export interface NamespaceValidationResult {
  poTotal: number;
  poUntranslated: number;
  reportedTotalKeys: number;
  reportedPending: number;
  status: 'ok' | 'error';
  message?: string;
}

export interface LanguageValidationResult {
  status: 'ok' | 'error';
  namespaces: Record<string, NamespaceValidationResult>;
}

export interface ValidatePoOutputResult {
  languages: Record<string, LanguageValidationResult>;
  ok: boolean;
}

export interface ValidatePoOutputOptions {
  poFilesDir: string;
  pendingReport: unknown;
}

type NamespaceClassification = { status: 'ok' } | { status: 'error'; message: string };

interface CliArgs {
  help: boolean;
  report?: string;
  poDir?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function assertValidPendingReport(value: unknown): asserts value is PoValidationReport {
  if (!isPlainRecord(value) || !isPlainRecord(value.languages)) {
    throw new Error('Invalid pending report: expected an object with a "languages" object');
  }

  const languageCodes = Object.keys(value.languages);
  if (languageCodes.length === 0) {
    throw new Error('Invalid pending report: "languages" has no entries - nothing to validate');
  }

  for (const lang of languageCodes) {
    if (!LANGUAGE_CODE_PATTERN.test(lang)) {
      throw new Error(`Invalid pending report: invalid language code "${lang}"`);
    }

    const reportedLang = value.languages[lang];
    if (!isPlainRecord(reportedLang) || !isPlainRecord(reportedLang.namespaces)) {
      throw new Error(`Invalid pending report: "${lang}" is missing a "namespaces" object`);
    }

    const namespaceNames = Object.keys(reportedLang.namespaces);
    if (namespaceNames.length === 0) {
      throw new Error(`Invalid pending report: "${lang}" has no namespaces - nothing to validate`);
    }

    for (const ns of namespaceNames) {
      if (!NAMESPACE_PATTERN.test(ns)) {
        throw new Error(`Invalid pending report: invalid namespace "${ns}" for language "${lang}"`);
      }

      const reportedNs = reportedLang.namespaces[ns];
      if (!isPlainRecord(reportedNs)) {
        throw new Error(`Invalid pending report: "${lang}/${ns}" must be an object`);
      }

      const { totalKeys, pending } = reportedNs;
      if (!isNonNegativeInteger(totalKeys) || !isNonNegativeInteger(pending)) {
        throw new Error(
          `Invalid pending report: "${lang}/${ns}" must have non-negative integer ` +
            'totalKeys/pending',
        );
      }

      if (pending > totalKeys) {
        throw new Error(
          `Invalid pending report: "${lang}/${ns}" has pending (${pending}) greater than ` +
            `totalKeys (${totalKeys})`,
        );
      }
    }
  }
}

export function countPoFile(poFilePath: string, po: typeof import('gettext-parser').po): PoCount {
  if (!fs.existsSync(poFilePath)) {
    throw new Error(`Expected PO file does not exist: ${poFilePath}`);
  }

  if (fs.statSync(poFilePath).size === 0) {
    throw new Error(`Expected PO file is empty: ${poFilePath}`);
  }

  let parsed: GetTextTranslations;
  try {
    parsed = po.parse(fs.readFileSync(poFilePath), { validation: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(`Expected PO file is not valid PO content: ${poFilePath}: ${message}`);
  }

  let total = 0;
  let untranslated = 0;

  for (const context of Object.keys(parsed.translations)) {
    const entries = parsed.translations[context] ?? {};

    for (const msgid of Object.keys(entries)) {
      if (msgid === '') continue;

      total++;
      const forms = entries[msgid]?.msgstr ?? [];
      if (forms.length === 0 || forms.every((s) => s === '')) {
        untranslated++;
      }
    }
  }

  if (total === 0) {
    throw new Error(`Expected PO file contains no translatable entries: ${poFilePath}`);
  }

  return { total, untranslated };
}

export function classifyNamespace(
  lang: string,
  poResult: PoCount,
  reportedNs: PoValidationNamespace,
): NamespaceClassification {
  if (poResult.total !== reportedNs.totalKeys) {
    return {
      status: 'error',
      message:
        `Unexpected total entry count for ${lang}: PO export has ${poResult.total} entries, ` +
        `detection reported ${reportedNs.totalKeys} English keys for this namespace. This ` +
        'converter maps each JSON key to exactly one PO entry for every key currently in this ' +
        'catalog; a mismatch means keys were dropped, merged (e.g. an old-format numbered ' +
        'plural), or duplicated, and must be investigated before trusting any translated-count ' +
        'comparison for this namespace.',
    };
  }

  if (poResult.untranslated === reportedNs.pending) {
    return { status: 'ok' };
  }

  return {
    status: 'error',
    message:
      `Unexpected mismatch for ${lang}: PO export reports ${poResult.untranslated} untranslated ` +
      `entries, detection reported ${reportedNs.pending} pending.`,
  };
}

export async function validatePoOutput({
  poFilesDir,
  pendingReport,
}: ValidatePoOutputOptions): Promise<ValidatePoOutputResult> {
  assertValidPendingReport(pendingReport);
  const { po } = await import('gettext-parser');

  const languages: Record<string, LanguageValidationResult> = {};
  let ok = true;

  for (const [lang, reportedLang] of Object.entries(pendingReport.languages)) {
    const namespaces: Record<string, NamespaceValidationResult> = Object.create(null);
    let langStatus: 'ok' | 'error' = 'ok';

    for (const [ns, reportedNs] of Object.entries(reportedLang.namespaces)) {
      const poResult = countPoFile(path.join(poFilesDir, lang, `${ns}.po`), po);
      const classification = classifyNamespace(lang, poResult, reportedNs);

      namespaces[ns] = {
        poTotal: poResult.total,
        poUntranslated: poResult.untranslated,
        reportedTotalKeys: reportedNs.totalKeys,
        reportedPending: reportedNs.pending,
        status: classification.status,
        message: classification.status === 'error' ? classification.message : undefined,
      };

      if (classification.status === 'error') {
        langStatus = 'error';
      }
    }

    languages[lang] = { status: langStatus, namespaces };

    if (langStatus === 'error') {
      ok = false;
    }
  }

  return { languages, ok };
}

export function printHumanReadable(result: ValidatePoOutputResult): void {
  const header = [
    'Language',
    'Namespace',
    'PO total',
    'PO untranslated',
    'Reported pending',
    'Status',
  ];
  const rows: string[][] = [];
  const messages: string[] = [];

  for (const [lang, langResult] of Object.entries(result.languages)) {
    for (const [ns, r] of Object.entries(langResult.namespaces)) {
      rows.push([
        lang,
        ns,
        String(r.poTotal),
        String(r.poUntranslated),
        String(r.reportedPending),
        r.status,
      ]);
      if (r.message) {
        messages.push(`[${lang}/${ns}] ${r.message}`);
      }
    }
  }

  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)),
  );
  const formatRow = (row: string[]) =>
    row.map((cell, i) => cell.padEnd(widths[i] ?? cell.length)).join('  ');

  console.log(formatRow(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  rows.forEach((row) => console.log(formatRow(row)));

  for (const message of messages) {
    console.log('');
    console.log(message);
  }
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      args.help = true;
    } else if (arg === '--report') {
      i++;
      args.report = argv[i];
    } else if (arg === '--po-dir') {
      i++;
      args.poDir = argv[i];
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(
      'Validate generated PO files against a check-pending-translations --json report.\n\n' +
        '--report <path>: path to a saved pending-translations JSON report\n' +
        '--po-dir <path>: path to the generated po-files directory\n',
    );
    return;
  }

  if (!args.report || !args.poDir) {
    throw new Error('--report and --po-dir are both required');
  }

  const pendingReport: unknown = JSON.parse(fs.readFileSync(args.report, 'utf8'));
  const result = await validatePoOutput({ poFilesDir: args.poDir, pendingReport });

  printHumanReadable(result);

  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((e) => {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`validate-po-output failed: ${message}`);
    process.exitCode = 1;
  });
}
