#!/usr/bin/env node
/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Validates PO files produced by the real i18n-to-po.js/export-pos.sh pipeline against
// a check-pending-translations.js --json report, using a real PO parser (gettext-parser -
// already installed transitively via i18next-conv, and declared directly in
// package.json at the same version i18next-conv already depends on) so headers,
// multiline values, and plural msgstr arrays are all handled correctly instead of by
// regex.
//
// i18n-to-po.js can silently produce no output for a language (its per-file errors are
// caught and logged, not propagated), so this module explicitly checks that every
// expected PO file exists, is non-empty, and parses as valid PO content before
// comparing counts.
//
// Key-to-entry mapping: i18next-conv's i18nextToPo (via gettext-converter's flatten())
// only collapses multiple JSON keys into one PO entry (with a msgid_plural and extra
// msgstr forms) for *old-format* numbered-plural keys (a "_plural" or trailing "_<N>"
// suffix) - it does this unconditionally based on key shape, with no opt-out. The
// current-format "_one"/"_other"/... suffixes used throughout this repo's catalogs are
// only recognized as plurals when the `compatibilityJSON: 'v4'` option is passed, which
// i18n-to-po.js does not do, so they are NOT collapsed: each remains its own PO entry.
// That makes the mapping 1:1 (English JSON key count == PO entry count) for every
// namespace file this repo currently has (verified empirically against the real
// locales/en catalog, and exercised by validate-po-output.spec.js against a synthetic
// old-format numbered-plural key, which the real converter does collapse). This 1:1
// assumption is still verified at runtime below rather than merely trusted, so it fails
// loudly if it's ever violated (an unexpected key merge/drop, or a future namespace file
// that uses old-format numbered plurals).
//
// Validation is per namespace file, not just aggregated per language: a namespace that
// loses entries could otherwise be masked by another namespace in the same language
// gaining the same number, if only the summed totals were compared.

const fs = require('fs');
const path = require('path');
const minimist = require('minimist');
const { po } = require('gettext-parser');

function countPoFile(poFilePath) {
  if (!fs.existsSync(poFilePath)) {
    throw new Error(`Expected PO file does not exist: ${poFilePath}`);
  }

  if (fs.statSync(poFilePath).size === 0) {
    throw new Error(`Expected PO file is empty: ${poFilePath}`);
  }

  let parsed;
  try {
    parsed = po.parse(fs.readFileSync(poFilePath));
  } catch (e) {
    throw new Error(`Expected PO file is not valid PO content: ${poFilePath}: ${e.message}`);
  }

  let total = 0;
  let untranslated = 0;

  for (const context of Object.keys(parsed.translations)) {
    const entries = parsed.translations[context];

    for (const msgid of Object.keys(entries)) {
      if (msgid === '') continue; // the PO header is stored as the empty-msgid entry

      total++;
      const forms = entries[msgid].msgstr || [];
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

// The only known, pre-existing discrepancy: Memsource's `zh-cn` code has no matching
// `locales/zh-cn/` directory (the real directory is `locales/zh`), so
// consolidateWithExistingTranslations in i18n-to-po.js never finds the existing
// Chinese translations and exports the entire catalog as blank. This recognizes only
// that exact signature (every entry comes back untranslated, with the total entry count
// otherwise matching as expected) rather than accepting any zh-cn mismatch, so it stops
// matching automatically once the export pipeline is fixed.
const KNOWN_ZH_CN_BUG_LANG = 'zh-cn';

function isKnownZhCnDiscrepancy(lang, poResult, reportedNs) {
  return (
    lang === KNOWN_ZH_CN_BUG_LANG &&
    poResult.untranslated !== reportedNs.pending &&
    poResult.untranslated === poResult.total &&
    reportedNs.pending < reportedNs.totalKeys
  );
}

// Called only once poResult.total === reportedNs.totalKeys has already been confirmed,
// so a coincidentally-matching untranslated count can never paper over a total-count
// mismatch (e.g. dropped, merged, or duplicated keys).
function classifyNamespace(lang, poResult, reportedNs) {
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

  if (isKnownZhCnDiscrepancy(lang, poResult, reportedNs)) {
    return {
      status: 'known-bug',
      message:
        `KNOWN BUG: ${lang} PO export reports ${poResult.untranslated} untranslated entries ` +
        `(expected ${reportedNs.pending}). consolidateWithExistingTranslations in i18n-to-po.js ` +
        'looks up locales/zh-cn/ instead of the real locales/zh/ directory, so the existing ' +
        'Chinese translations are never picked up. Not fixed in this change; tracked separately.',
    };
  }

  return {
    status: 'error',
    message:
      `Unexpected mismatch for ${lang}: PO export reports ${poResult.untranslated} untranslated ` +
      `entries, detection reported ${reportedNs.pending} pending.`,
  };
}

// pendingReport must come from check-pending-translations.js --json (or an equivalent
// structure), which is the single source of truth for which namespaces and languages
// are expected - this module does not independently rediscover them from the
// filesystem, so there is only one place that can disagree with the generated PO files.
function validatePoOutput({ poFilesDir, pendingReport }) {
  const languages = {};
  let ok = true;

  for (const lang of Object.keys(pendingReport.languages)) {
    const reportedLang = pendingReport.languages[lang];
    const namespaces = {};
    let langStatus = 'ok';

    for (const ns of Object.keys(reportedLang.namespaces)) {
      const reportedNs = reportedLang.namespaces[ns];
      const poResult = countPoFile(path.join(poFilesDir, lang, `${ns}.po`));
      const classification = classifyNamespace(lang, poResult, reportedNs);

      namespaces[ns] = {
        poTotal: poResult.total,
        poUntranslated: poResult.untranslated,
        reportedTotalKeys: reportedNs.totalKeys,
        reportedPending: reportedNs.pending,
        status: classification.status,
        message: classification.message,
      };

      if (classification.status === 'error') {
        langStatus = 'error';
      } else if (classification.status === 'known-bug' && langStatus !== 'error') {
        langStatus = 'known-bug';
      }
    }

    languages[lang] = { status: langStatus, namespaces };

    if (langStatus === 'error') {
      ok = false;
    }
  }

  return { languages, ok };
}

function printHumanReadable(result) {
  const header = [
    'Language',
    'Namespace',
    'PO total',
    'PO untranslated',
    'Reported pending',
    'Status',
  ];
  const rows = [];
  const messages = [];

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

  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const formatRow = (row) => row.map((cell, i) => cell.padEnd(widths[i])).join('  ');

  console.log(formatRow(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  rows.forEach((row) => console.log(formatRow(row)));

  for (const message of messages) {
    console.log('');
    console.log(message);
  }
}

function main() {
  const args = minimist(process.argv.slice(2), {
    string: ['report', 'po-dir'],
    boolean: ['help'],
    alias: { h: 'help' },
  });

  if (args.help) {
    console.log(
      'Validate generated PO files against a check-pending-translations.js --json report.\n\n' +
        '--report <path>: path to a saved pending-translations JSON report\n' +
        '--po-dir <path>: path to the generated po-files directory\n',
    );
    return;
  }

  if (!args.report || !args['po-dir']) {
    throw new Error('--report and --po-dir are both required');
  }

  const pendingReport = JSON.parse(fs.readFileSync(args.report, 'utf8'));
  const result = validatePoOutput({ poFilesDir: args['po-dir'], pendingReport });

  printHumanReadable(result);

  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(`validate-po-output failed: ${e.message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  countPoFile,
  isKnownZhCnDiscrepancy,
  classifyNamespace,
  validatePoOutput,
};
