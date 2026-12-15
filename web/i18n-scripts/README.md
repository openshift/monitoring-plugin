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

## Checking for pending translations

Run `npm run i18n:check-pending` (from `web`) to report, per language, how many
English keys are missing or empty in the existing translation files, with no
Memsource access required. For machine-readable output (e.g. to pipe into
`jq`), run `npm run --silent i18n:check-pending -- --json` — the `--silent`
flag is required here, otherwise npm prints its own banner lines to stdout
ahead of the JSON and breaks anything parsing it.

## Local dry run / preview

Run `./i18n-scripts/localization.sh -v <version> -s <sprint>` (from `web`,
also available as `npm run i18n:localization -- -v <version> -s <sprint>`) to
preview the next steps of the workflow above locally, without Memsource
credentials, API calls, or sending any email: it checks for pending
translations, generates PO files in an isolated temporary workspace (your
repository checkout, including any existing `po-files/`, is left untouched),
validates them against the pending-translations report, and previews the
Memsource project/upload and the localization request email.

Dry-run execution is the only supported mode today, and is the default: you
don't need to pass anything to get it, but `-n`/`--dry-run` are accepted
explicitly too (e.g. for scripts/docs that prefer to be explicit). `--live` is
reserved for a future live (non-dry-run) execution mode and is not implemented
yet — it requires Memsource integration to land first, and today it always
exits with an error. `--live` cannot be combined with `-n`/`--dry-run` or
`--test-email`. Prerequisites: `node`, `npm`, `git`, `jq`.

### Optional: sending a test email

Pass `--test-email <address>` to also send the exact content of the "Step 5"
email preview to a single address of your choosing, via `sendmail`, once PO
generation and validation have both succeeded:

```sh
./i18n-scripts/localization.sh -v 4.21 -s 258 --test-email you@redhat.com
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
