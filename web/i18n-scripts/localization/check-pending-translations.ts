/* eslint-disable no-console */

import * as fs from 'fs';
import * as path from 'path';
import { LANGUAGES, localeDirFor } from './languages';

export type TranslationCatalog = Record<string, string>;

export interface NamespaceReport {
  totalKeys: number;
  missing: number;
  empty: number;
  stale: number;
  pending: number;
}

export interface LanguageReport extends NamespaceReport {
  localeDir: string;
  translationRequired: boolean;
  namespaces: Record<string, NamespaceReport>;
}

export interface PendingReport {
  languages: Record<string, LanguageReport>;
  totalPending: number;
  translationRequired: boolean;
}

export interface ComputePendingReportOptions {
  webRoot?: string;
  localesDir?: string;
  languages?: readonly string[];
}

interface CliArgs {
  help: boolean;
  json: boolean;
}

export const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(-[a-z]{2,3})?$/;

export const NAMESPACE_PATTERN = /^[A-Za-z0-9_-]+$/;

export function validateLanguages(languages: readonly string[]): void {
  if (languages.length === 0) {
    throw new Error('Language list is empty');
  }

  const seen = new Set<string>();
  for (const lang of languages) {
    if (!LANGUAGE_CODE_PATTERN.test(lang)) {
      throw new Error(`Invalid language code "${lang}"`);
    }
    if (seen.has(lang)) {
      throw new Error(`Duplicate language code "${lang}"`);
    }
    seen.add(lang);
  }
}

export function assertValidCatalog(
  catalog: unknown,
  filePath: string,
): asserts catalog is TranslationCatalog {
  if (typeof catalog !== 'object' || catalog === null || Array.isArray(catalog)) {
    throw new Error(`Invalid translation catalog in ${filePath}: expected a flat JSON object`);
  }

  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value !== 'string') {
      throw new Error(
        `Invalid translation catalog in ${filePath}: value for key "${key}" is not a string`,
      );
    }
  }
}

export function readCatalogFile(filePath: string): TranslationCatalog {
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(`Failed to parse JSON in ${filePath}: ${message}`);
  }

  assertValidCatalog(parsed, filePath);
  return parsed;
}

export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

export function diffNamespace(
  englishJson: TranslationCatalog,
  targetFilePath: string,
): NamespaceReport {
  const englishKeys = Object.keys(englishJson);

  if (!fs.existsSync(targetFilePath)) {
    return {
      totalKeys: englishKeys.length,
      missing: englishKeys.length,
      empty: 0,
      stale: 0,
      pending: englishKeys.length,
    };
  }

  const targetJson = readCatalogFile(targetFilePath);
  const targetKeys = Object.keys(targetJson);

  const missing = englishKeys.filter((k) => !hasOwn(targetJson, k)).length;
  const empty = englishKeys.filter((k) => hasOwn(targetJson, k) && targetJson[k] === '').length;
  const stale = targetKeys.filter((k) => !hasOwn(englishJson, k)).length;

  return {
    totalKeys: englishKeys.length,
    missing,
    empty,
    stale,
    pending: missing + empty,
  };
}

export function computePendingReport(options: ComputePendingReportOptions = {}): PendingReport {
  const webRoot = options.webRoot || path.join(__dirname, '..', '..');
  const localesDir = options.localesDir || path.join(webRoot, 'locales');
  const enDir = path.join(localesDir, 'en');

  const languages = options.languages ?? LANGUAGES;
  validateLanguages(languages);

  if (!fs.existsSync(enDir)) {
    throw new Error(`English locale directory not found: ${enDir}`);
  }

  const namespaceFiles = fs.readdirSync(enDir).filter((f) => f.endsWith('.json'));

  if (namespaceFiles.length === 0) {
    throw new Error(`No English namespace files (*.json) found in ${enDir}`);
  }

  const englishNamespaces = namespaceFiles.map((file) => {
    const filePath = path.join(enDir, file);
    const catalog = readCatalogFile(filePath);
    if (Object.keys(catalog).length === 0) {
      throw new Error(`Empty English namespace: ${filePath}`);
    }
    return { file, catalog };
  });

  const report: PendingReport = { languages: {}, totalPending: 0, translationRequired: false };

  for (const memsourceLang of languages) {
    const dir = localeDirFor(memsourceLang);
    const targetDir = path.join(localesDir, dir);

    let totalKeys = 0;
    let pending = 0;
    let missing = 0;
    let empty = 0;
    let stale = 0;
    const namespaces: Record<string, NamespaceReport> = Object.create(null);

    for (const { file: nsFile, catalog: englishJson } of englishNamespaces) {
      const targetFilePath = path.join(targetDir, nsFile);

      const result = diffNamespace(englishJson, targetFilePath);

      namespaces[path.basename(nsFile, '.json')] = result;

      totalKeys += result.totalKeys;
      pending += result.pending;
      missing += result.missing;
      empty += result.empty;
      stale += result.stale;
    }

    report.languages[memsourceLang] = {
      localeDir: dir,
      totalKeys,
      missing,
      empty,
      stale,
      pending,
      translationRequired: pending > 0,
      namespaces,
    };

    report.totalPending += pending;
    if (pending > 0) {
      report.translationRequired = true;
    }
  }

  return report;
}

function printHumanReadable(report: PendingReport): void {
  const header = ['Language', 'Locale dir', 'Total keys', 'Missing', 'Empty', 'Stale', 'Pending'];
  const rows = Object.entries(report.languages).map(([lang, r]) => [
    lang,
    r.localeDir,
    String(r.totalKeys),
    String(r.missing),
    String(r.empty),
    String(r.stale),
    String(r.pending),
  ]);

  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)),
  );

  const formatRow = (row: string[]) =>
    row.map((cell, i) => cell.padEnd(widths[i] ?? cell.length)).join('  ');

  console.log(formatRow(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  rows.forEach((row) => console.log(formatRow(row)));

  console.log('');
  console.log(`Total pending translations: ${report.totalPending}`);
  console.log(`Translation required: ${report.translationRequired}`);
  console.log(
    '(Pending = keys missing from, or empty in, the existing translation file. Stale = keys present in the translation file but no longer in English; informational only.)',
  );
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { help: false, json: false };
  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      args.help = true;
    } else if (arg === '-j' || arg === '--json') {
      args.json = true;
    }
  }
  return args;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(
      'Report pending translations per language, read-only, no Memsource access required.\n\n-h, --help: help\n-j, --json: output machine-readable JSON instead of a table',
    );
    return;
  }

  const report = computePendingReport();

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanReadable(report);
  }
}

if (require.main === module) {
  try {
    main();
    process.exitCode = 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`check-pending-translations failed: ${message}`);
    process.exitCode = 1;
  }
}
