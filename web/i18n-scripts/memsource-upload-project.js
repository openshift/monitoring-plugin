#!/usr/bin/env node
/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

// Finds-or-detects, then creates, a Memsource project from the "OCP UI" template and
// uploads every expected PO file to it. Takes an already-generated PO directory as
// input - never calls export-pos.sh or i18n-to-po.js itself. Shared by both the
// manual memsource-upload.sh workflow and localization.sh's --live mode, so the
// create-project/upload logic exists in exactly one place.
//
// Safety model (deliberately simple, no persistent state):
// - A project-name collision is a hard stop, never a reuse: the same version/sprint/
//   branch can legitimately carry different translation content across separate runs,
//   so silently uploading into an old project risks mixing unrelated content.
// - There is no "already uploaded, skip it" resumption logic: an existing job for a
//   language does not prove every namespace file for it was uploaded or imported
//   successfully. Recovery from a partial failure is manual.
// - Nothing here is retried automatically; see memsource-api.js.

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
} = require('./memsource-api');

const TEMPLATE_UID = 'TuQURYmH0mjIpOgNMAQXh3'; // "OCP UI" Memsource project template

// webRoot/languagesShPath/localesDir are forwarded, unused by the real CLI, straight
// to check-pending-translations.js's own computePendingReport(options) so tests can
// point this at an isolated fixture instead of the real repository - the same
// override mechanism that module already exposes, not a new one. templateUid defaults
// to the production "OCP UI" template so the CLI's behavior is unchanged; callers (e.g.
// a manual verification script against a disposable test template) can override it.
async function run({
  poDir,
  name,
  webRoot,
  languagesShPath,
  localesDir,
  templateUid = TEMPLATE_UID,
}) {
  // Validate the complete expected PO file set - every namespace, every language -
  // against the pending-translations report before creating anything remote. Per-file
  // structural validation (countPoFile, used inside validatePoOutput) alone cannot
  // catch an entire namespace or language missing, or a completeness mismatch; this
  // reuses the exact same validatePoOutput the orchestrator (localization.sh) already
  // runs, so this check holds regardless of who generated --po-dir.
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
        'across runs. Investigate the existing project before proceeding: confirm whether ' +
        'its content is current, and if a new project is genuinely needed, retry with a ' +
        'different, more specific name (e.g. including a date or run id).',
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
        // Add project/file/language context here - memsource-api.js's own errors are
        // already sanitized, but have no way to know which project or run they belong
        // to. Never retried, never auto-deleted: the project and its already-uploaded
        // jobs are left exactly as they are for manual recovery.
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

module.exports = { run };
