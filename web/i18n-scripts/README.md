# Translation process

Translations for this project are managed using [Memsource](https://cloud.memsource.com/). The general process for handling translations is as follows:

## Pre-requisites

- Install the [unofficial Memsource CLI client](https://github.com/unofficial-memsource/memsource-cli-client#pip-install).
- [Configure it with your Memsource login info](https://github.com/unofficial-memsource/memsource-cli-client#configuration-red-hat-enterprise-linux-derivatives).

Once your login info is configured, you should be able to log in by running `source ~/.memsourcerc`.

## Translation workflow

1. **Navigate to the `web` folder**: `cd web`
1. **Generate english translations**: run `npm run i18n` to extract translatable strings from the codebase and generate/update the English translation files.
1. **Commit english translations**: commit and push the updated English translation files to the repository.
1. **Login to Memsource**: run `source ~/.memsourcerc` to authenticate the Memsource CLI client.
1. **Upload to Memsource**: run `./i18n-scripts/memsource-upload.sh -v <version> -s <sprint>`, in which `<version>` is the OCP version and `<sprint>` is the current sprint, for example `./memsource-upload.sh -v 4.21 -s 258`. This will generate `.po` files required by Memsource for every language listed in `i18n-scripts/languages.sh` and upload them to Memsource. Every time translations are required a new project should be created in Memsource, this is handled automatically by the script.
1. **Note the Memsource project link**: After the upload is complete, the script will output the Memsource project link. Make sure to copy it for the next step.
1. **Translate in Memsource**: Send an email to the globalization team `localization-requests@redhat.com` with CC to `team-observability-ui@redhat.com` with the Memsource project link and request translation for the required languages.
1. **Wait for translation completion**: Accessing memsource you can monitor the progress of the translations.
1. **Download translations**: once the translations are completed, run `./i18n-scripts/memsource-download.sh -p <project_id>` to download the translated `.po` files from Memsource, convert them back to the i18n JSON format, and create a commit. Check the translations for encoding errors and adjust the commit.

## TypeScript localization workflow

Run these commands from `web/` on a named Git branch with the frontend development
dependencies installed. Use the Node version selected by the repository's
`.nvmrc`. The npm commands use the local `ts-node` installation.

### Preview a translation request

```sh
npm run i18n:check-pending
npm run i18n:localization -- -v 4.21 -s 258
```

Replace the example version and sprint with the target OCP version and sprint.
The second command defaults to a dry run. You can also specify `-n` or `--dry-run`.
It reads the current catalogs under `locales/`. If the source strings have
changed, run the existing extraction step (`npm run i18n`) separately and review
the resulting catalog changes first.

Missing and empty translations count as pending. Stale keys are informational.
If nothing is pending, the workflow stops before PO generation. Otherwise it
generates and validates PO files for every configured language and English
namespace in a temporary workspace. It prints the proposed project name, file
list and email preview, then removes the workspace. The default dry run makes
no Memsource requests, sends no email and leaves any existing `po-files/` alone.

The TypeScript commands use [languages.ts](./localization/languages.ts).
Keep this list aligned with `languages.sh` while the legacy workflow remains
available. Simplified Chinese uses `zh` for the catalog directory, `zh-cn` for
PO output and `zh_cn` for the Memsource API.

### Test email

Adding `--test-email <address>` to a dry run **submits a real email** through
`sendmail` after successful validation. Use your own address. It becomes both
sender and sole recipient, with no Cc or Bcc. The subject starts with
`[TEST - DRY RUN]` and the body contains a placeholder project link.
No Memsource credentials are needed. Successful submission does not confirm
delivery.

### Live requests

Both live modes create a real Memsource project and upload files when translations
are pending. Review a dry run first. Choose exactly one of the options below.
Combining `--live` with `-n` or `--dry-run` is an error.

- **Test project** — use `--live --test-email <address>` with your own address.
  The CLI uses the dedicated test template, prefixes the project name with
  `[TEST]` and sends a `[TEST - LIVE]` message containing the verified project
  URL only to that address. There is no Cc or Bcc. Check the template's own
  notifications and provider assignments separately before use.
- **Production project** — use `--live --live-from <sender-address>` to send
  the request to the globalization team.

Example for an authorized test project, after replacing the example address
with your own address.

```sh
npm run i18n:localization -- -v 4.21 -s 258 --live --test-email you@example.com
```

Both modes have the following prerequisites.

- Provide `MEMSOURCE_TOKEN` or both `MEMSOURCE_USERNAME` and
  `MEMSOURCE_PASSWORD` through the environment. Keep credentials out of
  command arguments and version control.
- Ensure an executable `sendmail` is on an absolute directory in `PATH`.
- The import timeout defaults to five minutes per job. To override it, set
  `MEMSOURCE_IMPORT_TIMEOUT_MS` to a positive integer in milliseconds.

The project name includes the OCP version, sprint and current branch. The
uploader stops if that name already exists. After a successful upload, the
workflow checks the project link against the returned UID before submitting
the email. Production mode sends to `localization-requests@redhat.com` with a copy to
`team-observability-ui@redhat.com`. Use the existing download procedure above
when translations are ready.

PO files keep the i18next key as the message ID. When the English text
differs, an extracted comment supplies the source text for translators.
Before upload, the CLI compares staged entries with a fresh export from
the current catalogs. Regenerate older PO files if this check fails.

### Recover from a failure

- If export or validation fails, correct the catalogs and repeat the dry run.
- If upload fails or is interrupted, inspect Memsource for the project name
  and any imported jobs before retrying. A project may already exist.
- If mail submission fails after upload, keep the project and check whether
  the message was queued. If it was not, recreate the request using the logged
  project URL. Use the production recipients above for production requests.
  For live tests, send only to your test address. Do not repeat the upload.

### Individual tools

| Command                                                                     | Effect                                                                                                                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run --silent i18n:check-pending -- --json`                             | Prints the pending report as JSON. Use `--silent` to suppress the npm banner.                                                                                       |
| `npm run i18n:to-po -- -l ja -f plugin__monitoring-plugin`                  | Writes or replaces one PO file under `po-files/ja/`. Pass the namespace without `.json`.                                                                            |
| `npm run i18n:validate-po -- --report <report.json> --po-dir <directory>`   | Checks the complete PO set against a saved JSON report. Matching entry and untranslated counts do not prove the strings match.                                      |
| `npm run i18n:upload-project -- --po-dir <directory> --name <project-name>` | **Live upload only.** Creates a project from an existing PO set without sending email. Use only freshly generated, trusted files. This command has no dry-run mode. |

### Local verification

```sh
npm run lint:tsc:i18n
npx eslint i18n-scripts/localization/
npx vitest run i18n-scripts/localization/
```

The tests use fixtures for Memsource and email submission. They require no
live credentials or mail delivery.
