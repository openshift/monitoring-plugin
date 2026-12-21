#!/usr/bin/env node
/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Read-only pending-translation report, using the same key-diffing idea as
// consolidateWithExistingTranslations in ./i18n-to-po.js. No writes, no PO
// conversion, no Memsource/network calls.

const fs = require('fs');
const path = require('path');
const minimist = require('minimist');

// Mirrors memsource-download.sh's zh-cn -> zh mapping, since the on-disk locale
// directory is "zh" while languages.sh/Memsource use "zh-cn".
const MEMSOURCE_TO_LOCALE_DIR = {
  'zh-cn': 'zh',
};

function localeDirFor(memsourceLang) {
  return MEMSOURCE_TO_LOCALE_DIR[memsourceLang] || memsourceLang;
}

const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}(-[a-z]{2,3})?$/;

// Only supports an array of quoted string literals, e.g. LANGUAGES=( 'ja' 'ko' );
// anything else between the parens is rejected rather than silently skipped.
function parseLanguagesFile(languagesShPath) {
  const content = fs.readFileSync(languagesShPath, 'utf8');
  const arrayMatch = content.match(/^[ \t]*(?:export[ \t]+)?LANGUAGES=\(([^)]*)\)/m);

  if (!arrayMatch) {
    throw new Error(`Could not find a LANGUAGES=(...) array in ${languagesShPath}`);
  }

  const inner = arrayMatch[1];
  const itemPattern = /'([^']*)'|"([^"]*)"/g;
  const languages = [];
  let cursor = 0;
  let match;

  while ((match = itemPattern.exec(inner)) !== null) {
    const between = inner.slice(cursor, match.index);
    if (between.trim() !== '') {
      throw new Error(
        `Unsupported syntax in LANGUAGES array near "${between.trim()}" in ${languagesShPath}`,
      );
    }
    languages.push(match[1] !== undefined ? match[1] : match[2]);
    cursor = itemPattern.lastIndex;
  }

  const trailing = inner.slice(cursor);
  if (trailing.trim() !== '') {
    throw new Error(
      `Unsupported syntax in LANGUAGES array near "${trailing.trim()}" in ${languagesShPath}`,
    );
  }

  if (languages.length === 0) {
    throw new Error(`LANGUAGES array in ${languagesShPath} is empty or unparseable`);
  }

  const seen = new Set();
  for (const lang of languages) {
    if (!LANGUAGE_CODE_PATTERN.test(lang)) {
      throw new Error(`Invalid language code "${lang}" in ${languagesShPath}`);
    }
    if (seen.has(lang)) {
      throw new Error(`Duplicate language code "${lang}" in ${languagesShPath}`);
    }
    seen.add(lang);
  }

  return languages;
}

// A catalog must be a flat object of string values; reject anything else
// rather than silently mis-counting it.
function assertValidCatalog(catalog, filePath) {
  if (typeof catalog !== 'object' || catalog === null || Array.isArray(catalog)) {
    throw new Error(`Invalid translation catalog in ${filePath}: expected a flat JSON object`);
  }

  for (const key of Object.keys(catalog)) {
    if (typeof catalog[key] !== 'string') {
      throw new Error(
        `Invalid translation catalog in ${filePath}: value for key "${key}" is not a string`,
      );
    }
  }
}

function readCatalogFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed;

  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Failed to parse JSON in ${filePath}: ${e.message}`);
  }

  assertValidCatalog(parsed, filePath);
  return parsed;
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function diffNamespace(englishJson, targetFilePath) {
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

// webRoot/languagesShPath/localesDir are overridable so tests can point at
// isolated fixture directories instead of the real repository.
function computePendingReport(options = {}) {
  const webRoot = options.webRoot || path.join(__dirname, '..');
  const languagesShPath = options.languagesShPath || path.join(__dirname, 'languages.sh');
  const localesDir = options.localesDir || path.join(webRoot, 'locales');
  const enDir = path.join(localesDir, 'en');

  const languages = parseLanguagesFile(languagesShPath);

  if (!fs.existsSync(enDir)) {
    throw new Error(`English locale directory not found: ${enDir}`);
  }

  const namespaceFiles = fs.readdirSync(enDir).filter((f) => f.endsWith('.json'));

  if (namespaceFiles.length === 0) {
    throw new Error(`No English namespace files (*.json) found in ${enDir}`);
  }

  const englishByNamespace = {};
  for (const nsFile of namespaceFiles) {
    englishByNamespace[nsFile] = readCatalogFile(path.join(enDir, nsFile));
  }

  const report = { languages: {}, totalPending: 0, translationRequired: false };

  for (const memsourceLang of languages) {
    const dir = localeDirFor(memsourceLang);
    const targetDir = path.join(localesDir, dir);

    let totalKeys = 0;
    let pending = 0;
    let missing = 0;
    let empty = 0;
    let stale = 0;
    const namespaces = Object.create(null);

    for (const nsFile of namespaceFiles) {
      // When targetDir doesn't exist, pass it through as-is; diffNamespace treats any
      // non-existent path as fully untranslated.
      const targetFilePath = fs.existsSync(targetDir) ? path.join(targetDir, nsFile) : targetDir;

      const result = diffNamespace(englishByNamespace[nsFile], targetFilePath);

      // Keyed by PO basename so consumers (e.g. validate-po-output.js) can check each
      // generated PO file independently instead of only aggregate per-language totals.
      namespaces[path.basename(nsFile, '.json')] = {
        totalKeys: result.totalKeys,
        missing: result.missing,
        empty: result.empty,
        stale: result.stale,
        pending: result.pending,
      };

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

function printHumanReadable(report) {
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

  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));

  const formatRow = (row) => row.map((cell, i) => cell.padEnd(widths[i])).join('  ');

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

function main() {
  const args = minimist(process.argv.slice(2), {
    boolean: ['help', 'json'],
    alias: { h: 'help', j: 'json' },
  });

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
    console.error(`check-pending-translations failed: ${e.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  computePendingReport,
  parseLanguagesFile,
  localeDirFor,
  diffNamespace,
  assertValidCatalog,
  LANGUAGE_CODE_PATTERN,
};
