#!/usr/bin/env node
/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Verifies generated PO files against the expected namespaces and translation counts.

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
    parsed = po.parse(fs.readFileSync(poFilePath), { validation: true });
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

// Checks the total count first, so a coincidentally-matching untranslated count can
// never mask a total-count mismatch (e.g. dropped, merged, or duplicated keys).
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

  return {
    status: 'error',
    message:
      `Unexpected mismatch for ${lang}: PO export reports ${poResult.untranslated} untranslated ` +
      `entries, detection reported ${reportedNs.pending} pending.`,
  };
}

// pendingReport (from check-pending-translations.js) is the sole source of truth for
// expected namespaces/languages; this never rediscovers them from the filesystem.
function validatePoOutput({ poFilesDir, pendingReport }) {
  const languages = {};
  let ok = true;

  for (const lang of Object.keys(pendingReport.languages)) {
    const reportedLang = pendingReport.languages[lang];
    const namespaces = Object.create(null);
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
  classifyNamespace,
  validatePoOutput,
  printHumanReadable,
};
