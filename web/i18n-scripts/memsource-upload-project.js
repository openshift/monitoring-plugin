#!/usr/bin/env node
/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Creates a Memsource project from the OCP UI template and uploads --po-dir's PO files;
// shared by memsource-upload.sh and localization.js --live (see README.md for details).

const path = require('path');
const minimist = require('minimist');
const { computePendingReport } = require('./check-pending-translations');
const { validatePoOutput } = require('./validate-po-output');
const {
  apiLangFor,
  projectUrl,
  login,
  findProjectByName,
  createProjectFromTemplate,
  createJob,
  resolveImportTimeoutMs,
} = require('./memsource-api');

const TEMPLATE_UID = 'TuQURYmH0mjIpOgNMAQXh3'; // "OCP UI" Memsource project template

// webRoot/languagesShPath/localesDir reuse check-pending-translations.js's own
// test-fixture override; templateUid defaults to production so the CLI is unaffected.
async function run({
  poDir,
  name,
  webRoot,
  languagesShPath,
  localesDir,
  templateUid = TEMPLATE_UID,
}) {
  // Fail fast on a misconfigured MEMSOURCE_IMPORT_TIMEOUT_MS, before any network call.
  resolveImportTimeoutMs();

  // Per-file checks alone can't catch a whole missing namespace/language; this reuses
  // the same completeness check localization.js already runs before upload.
  const pendingReport = computePendingReport({ webRoot, languagesShPath, localesDir });
  const validation = validatePoOutput({ poFilesDir: poDir, pendingReport });
  if (!validation.ok) {
    throw new Error(
      `PO output under ${poDir} failed validation; aborting before creating any Memsource ` +
        'resources. Re-run validate-po-output.js directly against this directory for details.',
    );
  }

  const token = await login();

  const existing = await findProjectByName(token, name);
  if (existing) {
    throw new Error(
      `A Memsource project named "${name}" already exists: ${projectUrl(existing.uid)}. ` +
        'Not reusing or uploading into it - the same name can carry different content ' +
        'across runs. Inspect the existing project in Memsource; if a new project is ' +
        'genuinely needed, rename or delete the existing one there first, then rerun ' +
        '(neither wrapper script accepts a custom project name).',
    );
  }

  const project = await createProjectFromTemplate(token, { name, templateUid });

  const languages = Object.keys(pendingReport.languages);
  const uploaded = {};

  for (const lang of languages) {
    const namespaces = Object.keys(pendingReport.languages[lang].namespaces);
    uploaded[lang] = [];

    for (const ns of namespaces) {
      const filePath = path.join(poDir, lang, `${ns}.po`);
      try {
        // Sequential, not parallel: keeps failure attribution to a single file/language
        // unambiguous, and avoids concurrent POSTs against a single new project.
        // eslint-disable-next-line no-await-in-loop
        await createJob(token, { projectUid: project.uid, apiLang: apiLangFor(lang), filePath });
      } catch (err) {
        // Add project/file/language context memsource-api.js's own errors can't know.
        throw new Error(
          `Upload failed for ${lang}/${ns}.po in Memsource project ${project.uid} ` +
            `(${projectUrl(project.uid)}): ${err.message}`,
        );
      }
      uploaded[lang].push(ns);
    }
  }

  return { uid: project.uid, url: projectUrl(project.uid), languages: uploaded };
}

function main() {
  const args = minimist(process.argv.slice(2), {
    string: ['po-dir', 'name'],
    boolean: ['help'],
    alias: { h: 'help' },
  });

  if (args.help) {
    console.log(
      'Validate, then create a Memsource project from the OCP UI template and upload PO files.\n\n' +
        '--po-dir <path>: directory of already-generated PO files (<po-dir>/<lang>/<ns>.po)\n' +
        '--name <name>:   exact Memsource project name to create\n\n' +
        'Requires MEMSOURCE_TOKEN, or both MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD.\n',
    );
    return Promise.resolve();
  }

  if (!args['po-dir'] || !args.name) {
    return Promise.reject(new Error('--po-dir and --name are both required'));
  }

  return run({ poDir: args['po-dir'], name: args.name }).then((result) => {
    console.log(JSON.stringify(result, null, 2));
  });
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`memsource-upload-project failed: ${e.message}`);
    process.exitCode = 1;
  });
}

module.exports = { run, TEMPLATE_UID };
