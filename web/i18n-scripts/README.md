# Translation process

Translations for this project are managed using [Memsource](https://cloud.memsource.com/). The general process for handling translations is as follows:

## Pre-requisites

Uploading PO files (`memsource-upload.sh`, and `localization.js --live`) talks
directly to the Memsource REST API and only needs credentials, set as
environment variables — see [Memsource credentials](#memsource-credentials)
below.

Downloading translations (`memsource-download.sh`) still uses the
[unofficial Memsource CLI client](https://github.com/unofficial-memsource/memsource-cli-client#pip-install),
[configured with your Memsource login info](https://github.com/unofficial-memsource/memsource-cli-client#configuration-red-hat-enterprise-linux-derivatives).
Once configured, run `source ~/.memsourcerc` to authenticate it.

## Memsource credentials

Set these environment variables before running `memsource-upload.sh` or
`localization.js --live`:

- `MEMSOURCE_USERNAME` / `MEMSOURCE_PASSWORD` — your Memsource login username
  (not necessarily your email address) and password. Enter the password
  interactively so it never lands in shell history, e.g.:

  ```sh
  export MEMSOURCE_USERNAME=<your-memsource-username>
  read -rs MEMSOURCE_PASSWORD
  export MEMSOURCE_PASSWORD
  ```

- `MEMSOURCE_TOKEN` — optional. If set, it is used directly and
  `MEMSOURCE_USERNAME`/`MEMSOURCE_PASSWORD` are not needed; useful for CI,
  where a short-lived token (or `MEMSOURCE_USERNAME`/`MEMSOURCE_PASSWORD`) can
  be injected as a pipeline secret.
- `MEMSOURCE_IMPORT_TIMEOUT_MS` — optional, defaults to `300000` (5 minutes).
  How long to wait for each uploaded PO file to finish importing before giving
  up. Must be a positive integer of milliseconds, no larger than `2147483647`
  (the JavaScript timer limit).

These variables are read directly from the environment; nothing is ever
auto-sourced from `~/.memsourcerc`. If you already source it for the CLI
client (used by `memsource-download.sh`), make sure it also exports these
same names. Credentials and tokens are never logged, and dry-run execution
(the default) never reads or requires any of them.

## Translation workflow

1. **Navigate to the `web` folder**: `cd web`
1. **Generate english translations**: run `npm run i18n` to extract translatable strings from the codebase and generate/update the English translation files.
1. **Commit english translations**: commit and push the updated English translation files to the repository.
1. **Set Memsource credentials**: see [Memsource credentials](#memsource-credentials) above.
1. **Upload to Memsource**: run `./i18n-scripts/memsource-upload.sh -v <version> -s <sprint>`, in which `<version>` is the OCP version and `<sprint>` is the current sprint, for example `./memsource-upload.sh -v 4.21 -s 258`. This will generate `.po` files required by Memsource for every language listed in `i18n-scripts/languages.sh`, validate them, and upload them to Memsource. A new project is always created; if a project with the exact same name already exists, the script stops and reports its link without reusing, merging into, or renaming/deleting it — inspect the existing project in Memsource and, if a new project is genuinely needed, rename or delete the old one there yourself (neither script accepts a custom project name). The generated `po-files/` directory is always removed when the script finishes, whether it succeeds or fails.
1. **Note the Memsource project link**: After the upload is complete, the script will output the Memsource project link. Make sure to copy it for the next step.
1. **Translate in Memsource**: Send an email to the globalization team `localization-requests@redhat.com` with CC to `team-observability-ui@redhat.com` with the Memsource project link and request translation for the required languages.
1. **Wait for translation completion**: Accessing memsource you can monitor the progress of the translations.
1. **Download translations**: once the translations are completed, run `./i18n-scripts/memsource-download.sh -p <project_id>` to download the translated `.po` files from Memsource, convert them back to the i18n JSON format, and create a commit. Check the translations for encoding errors and adjust the commit.

## Checking for pending translations

Run `npm run i18n:check-pending` (from `web`) to report, per language, how many
English keys are missing or empty in the existing translation files, with no
Memsource access required. For machine-readable output (e.g. to pipe into
`jq`), run `npm run --silent i18n:check-pending -- --json` — the `--silent`
flag is required here, otherwise npm prints its own banner lines to stdout
ahead of the JSON and breaks anything parsing it.

## Local dry run / preview

Run `node ./i18n-scripts/localization.js -v <version> -s <sprint>` (from `web`,
also available as `npm run i18n:localization -- -v <version> -s <sprint>`) to
preview the next steps of the workflow above locally, without Memsource
credentials, API calls, or sending any email: it checks for pending
translations, generates PO files in an isolated temporary workspace (your
repository checkout, including any existing `po-files/`, is left untouched),
validates them against the pending-translations report, and previews the
Memsource project/upload and the localization request email.

Dry-run is the default: you don't need to pass anything to get it, but
`-n`/`--dry-run` are accepted explicitly too (e.g. for scripts/docs that
prefer to be explicit). Prerequisites: `node`, `npm`, `git`.

`jq` is required to run `npm run test:unit` from `web`: `memsource-upload.spec.js`
runs `memsource-upload.sh` as a real subprocess and fails fast with a clear error if
`jq` is missing. `localization.js`/`localization.spec.js` don't use `jq`.

### Live execution

Pass `--live --live-from <address>` to actually create the Memsource project,
upload the PO files, and send the real localization request email to the
globalization team, instead of only previewing these steps:

```sh
export MEMSOURCE_USERNAME=<your-memsource-username>
read -rs MEMSOURCE_PASSWORD
export MEMSOURCE_PASSWORD
node ./i18n-scripts/localization.js -v 4.21 -s 258 --live --live-from you@redhat.com
```

- `--live-from <address>` is required with `--live` and has no default — it's
  always the explicit sender of the real email, validated the same way as
  `--test-email`'s address (single address, no header-injection characters).
- Requires Memsource credentials (see
  [Memsource credentials](#memsource-credentials) above); validated before
  anything is created.
- `--live` cannot be combined with `-n`/`--dry-run` or `--test-email`.
- If a project with the exact computed name already exists, or if any file
  fails to upload or import, the script exits non-zero, reports the project's
  link (and, for an upload failure, the file that failed), and does **not**
  send the localization request email or delete anything — recovery is
  manual: inspect the existing/partial project in Memsource and, if needed,
  rename or delete it there yourself before retrying. The real email is only
  sent once every expected file and language has been successfully uploaded
  and imported.
- If the upload succeeds but sending the email itself fails, the script
  reports the real (already-created) project link and prints the exact email
  text to send manually — the upload itself is not retried or undone.

### Optional: sending a test email

Pass `--test-email <address>` to also send the exact content of the "Step 5"
email preview to a single address of your choosing, via `sendmail`, once PO
generation and validation have both succeeded:

```sh
node ./i18n-scripts/localization.js -v 4.21 -s 258 --test-email you@redhat.com
```

This requires `sendmail` to be available on `PATH` (on a Red Hat Mac this is
typically `/usr/sbin/sendmail`, already on `PATH` by default). The address is
used as both the `From` and `To` header — never the globalization team, and
never with `Cc`/`Bcc` — and the subject is prefixed with
`[TEST - DRY RUN]`. The address is validated and rejected if it contains
multiple recipients, header-injection characters (newlines), or is otherwise
malformed.

A zero exit code from `sendmail` means the message was submitted/queued
locally; it does **not** confirm the message was actually delivered to the
recipient's mailbox — the script's output makes this distinction explicit.
Without `--test-email`, behavior is unchanged: no email is ever sent.
