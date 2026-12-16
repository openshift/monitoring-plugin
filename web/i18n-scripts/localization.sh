#!/usr/bin/env bash
set -euo pipefail

PLUGIN_NAME="monitoring-plugin"

usage() {
    cat <<'EOF'
Usage: i18n-scripts/localization.sh -v <version> -s <sprint> [-n|--dry-run] [--test-email <address>]
       i18n-scripts/localization.sh -v <version> -s <sprint> --live --live-from <address>

Run the localization workflow: detect pending translations, generate PO files in
an isolated temporary workspace, and validate them against the detection report.
Run from the "web" directory, like the other i18n-scripts.

Dry-run is the default: it previews the Memsource project/upload and the
localization request email, with no Memsource API calls, authentication, or
(unless --test-email is given) email sending performed.

  -v <version>          OCP version, dot-separated numbers (e.g. 4.21), used in
                         the Memsource project name
  -s <sprint>            Sprint number, a plain integer (e.g. 258), used in
                         the Memsource project name
  -n, --dry-run          Explicitly request a dry run (this is already the
                         default; accepted for explicitness in scripts/docs)
  --live                 Create a real Memsource project from the validated PO
                         files and send the real localization request email.
                         Requires --live-from and Memsource credentials (see
                         README.md). Cannot be combined with -n/--dry-run or
                         --test-email.
  --live-from <address>  Required with --live: the "From" address used to send
                         the real localization request email. Never inferred or
                         defaulted - always explicit.
  --test-email <address> Optional: after a successful dry run, send the preview
                         email's exact content to this single address via
                         sendmail, with both From and To set to it (never to the
                         globalization team, never with Cc/Bcc). The subject is
                         prefixed with "[TEST - DRY RUN]". A successful sendmail
                         exit code confirms local submission only, not that the
                         message was actually delivered.
  -h                     Show this help

Prerequisites: node, npm, git, jq. sendmail is required for --test-email or --live.
EOF
}

# Shared by --test-email and --live-from: both are single email addresses with the
# same injection/format risks, so the checks live in one place rather than twice.
validate_email_arg() {
    local value="$1"
    local label="$2"

    if [[ -z "$value" ]]; then
        echo "Error: $label must not be empty." >&2
        exit 1
    fi
    if [[ "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then
        echo "Error: $label must not contain newline characters." >&2
        exit 1
    fi
    if [[ "$value" == *,* || "$value" == *';'* || "$value" == *' '* ]]; then
        echo "Error: $label must be a single address (no commas, semicolons, or spaces)." >&2
        exit 1
    fi
    if [[ "$value" == -* ]]; then
        echo "Error: $label must not begin with a hyphen (got: '$value')." >&2
        exit 1
    fi
    if [[ ! "$value" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]]; then
        echo "Error: $label is not a valid email address: '$value'." >&2
        exit 1
    fi
}

VERSION=""
SPRINT=""
DRY_RUN_GIVEN=0
LIVE_GIVEN=0
LIVE_FROM=""
LIVE_FROM_GIVEN=0
TEST_EMAIL=""
TEST_EMAIL_GIVEN=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        -v)
            if [[ $# -lt 2 ]]; then
                echo "Error: -v requires a value." >&2
                exit 1
            fi
            VERSION="$2"
            shift 2
            ;;
        -s)
            if [[ $# -lt 2 ]]; then
                echo "Error: -s requires a value." >&2
                exit 1
            fi
            SPRINT="$2"
            shift 2
            ;;
        -n | --dry-run)
            DRY_RUN_GIVEN=1
            shift
            ;;
        --live)
            LIVE_GIVEN=1
            shift
            ;;
        --live-from)
            if [[ $# -lt 2 ]]; then
                echo "Error: --live-from requires a value." >&2
                exit 1
            fi
            if [[ "$LIVE_FROM_GIVEN" -eq 1 ]]; then
                echo "Error: --live-from may only be given once." >&2
                exit 1
            fi
            LIVE_FROM="$2"
            LIVE_FROM_GIVEN=1
            shift 2
            ;;
        --test-email)
            if [[ $# -lt 2 ]]; then
                echo "Error: --test-email requires a value." >&2
                exit 1
            fi
            if [[ "$TEST_EMAIL_GIVEN" -eq 1 ]]; then
                echo "Error: --test-email may only be given once." >&2
                exit 1
            fi
            TEST_EMAIL="$2"
            TEST_EMAIL_GIVEN=1
            shift 2
            ;;
        -h)
            usage
            exit 0
            ;;
        *)
            usage >&2
            exit 1
            ;;
    esac
done

if [[ -z "$VERSION" || -z "$SPRINT" ]]; then
    echo "Error: -v <version> and -s <sprint> are required." >&2
    usage >&2
    exit 1
fi

if [[ ! "$VERSION" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
    echo "Error: -v <version> must look like '4.21' (got: '$VERSION')." >&2
    exit 1
fi

if [[ ! "$SPRINT" =~ ^[0-9]+$ ]]; then
    echo "Error: -s <sprint> must be a plain number (got: '$SPRINT')." >&2
    exit 1
fi

# Validate --live's prerequisites up front, before any side effects happen.
if [[ "$LIVE_GIVEN" -eq 1 ]]; then
    if [[ "$DRY_RUN_GIVEN" -eq 1 || "$TEST_EMAIL_GIVEN" -eq 1 ]]; then
        echo "Error: --live cannot be combined with -n/--dry-run or --test-email." >&2
        exit 1
    fi
    if [[ "$LIVE_FROM_GIVEN" -ne 1 ]]; then
        echo "Error: --live requires --live-from <address> (the sender for the real" >&2
        echo "localization request email). There is no default or inferred sender." >&2
        exit 1
    fi
    if [[ -z "${MEMSOURCE_TOKEN:-}" ]] && { [[ -z "${MEMSOURCE_USERNAME:-}" ]] || [[ -z "${MEMSOURCE_PASSWORD:-}" ]]; }; then
        echo "Error: --live requires Memsource credentials: set MEMSOURCE_TOKEN, or both" >&2
        echo "MEMSOURCE_USERNAME and MEMSOURCE_PASSWORD (see README.md)." >&2
        exit 1
    fi
elif [[ "$LIVE_FROM_GIVEN" -eq 1 ]]; then
    echo "Error: --live-from requires --live." >&2
    exit 1
fi

if [[ "$TEST_EMAIL_GIVEN" -eq 1 ]]; then
    validate_email_arg "$TEST_EMAIL" "--test-email"
fi
if [[ "$LIVE_FROM_GIVEN" -eq 1 ]]; then
    validate_email_arg "$LIVE_FROM" "--live-from"
fi

for tool in node npm git jq; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "Error: required tool '$tool' not found on PATH." >&2
        exit 1
    fi
done

SENDMAIL_BIN=""
if [[ "$TEST_EMAIL_GIVEN" -eq 1 || "$LIVE_GIVEN" -eq 1 ]]; then
    if ! SENDMAIL_BIN="$(command -v sendmail)"; then
        echo "Error: sendmail was not found on PATH (required for --test-email/--live)." >&2
        exit 1
    fi
fi

if [[ ! -f ./i18n-scripts/check-pending-translations.js ]]; then
    echo "Error: run this script from the 'web' directory." >&2
    exit 1
fi

# Captured here, before the temporary workspace (which has no .git of its own) exists.
REPO_ROOT="$(pwd)"
BRANCH="$(git branch --show-current)"

if [[ -z "$BRANCH" ]]; then
    echo "Error: could not determine the current git branch (detached HEAD?)." >&2
    echo "Check out a branch before running this script." >&2
    exit 1
fi

echo "=== Step 1: Checking pending translations ==="
if ! PENDING_JSON=$(node ./i18n-scripts/check-pending-translations.js --json); then
    echo "Error: pending-translation detection failed." >&2
    exit 1
fi

TRANSLATION_REQUIRED=$(echo "$PENDING_JSON" | jq -r '.translationRequired')
TOTAL_PENDING=$(echo "$PENDING_JSON" | jq -r '.totalPending')
LANG_COUNT=$(echo "$PENDING_JSON" | jq -r '.languages | length')

if [[ "$TRANSLATION_REQUIRED" != "true" ]]; then
    echo "No pending translations ($TOTAL_PENDING). Nothing to do."
    exit 0
fi

echo "Pending translations found: $TOTAL_PENDING across $LANG_COUNT language(s)."

WORKDIR=""
cleanup() {
    if [[ -n "$WORKDIR" && -d "$WORKDIR" ]]; then
        rm -rf "$WORKDIR"
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo ""
echo "=== Step 2: Generating PO files in an isolated workspace (repository untouched) ==="
WORKDIR="$(mktemp -d)"
echo "Workspace: $WORKDIR"

mkdir -p "$WORKDIR/web"
cp -r ./i18n-scripts "$WORKDIR/web/"
cp -r ./locales "$WORKDIR/web/"
cp ./package.json "$WORKDIR/web/"
ln -s "$REPO_ROOT/node_modules" "$WORKDIR/web/node_modules"

if ! (cd "$WORKDIR/web" && ./i18n-scripts/export-pos.sh); then
    echo "Error: PO export pipeline failed." >&2
    exit 1
fi

echo ""
echo "=== Step 3: Validating generated PO files against the detection report ==="
echo "$PENDING_JSON" >"$WORKDIR/pending-report.json"

if ! node ./i18n-scripts/validate-po-output.js \
    --report "$WORKDIR/pending-report.json" \
    --po-dir "$WORKDIR/web/po-files"; then
    echo "Error: PO validation failed (see above). Aborting dry run." >&2
    exit 1
fi

PROJECT_NAME="[OCP $VERSION] UI Localization $PLUGIN_NAME - Sprint $SPRINT/Branch $BRANCH"
TARGET_LANGUAGES=$(echo "$PENDING_JSON" | jq -r '.languages | keys | join(" ")')

if [[ "$LIVE_GIVEN" -eq 1 ]]; then
    echo ""
    echo "=== Step 4: Creating Memsource project and uploading PO files ==="
    if ! PROJECT_JSON=$(cd "$WORKDIR/web" && node ./i18n-scripts/memsource-upload-project.js --po-dir po-files --name "$PROJECT_NAME"); then
        echo "Error: Memsource upload failed (see above). No localization request email was sent." >&2
        exit 1
    fi
    PROJECT_UID=$(echo "$PROJECT_JSON" | jq -r '.uid // empty')
    PROJECT_URL=$(echo "$PROJECT_JSON" | jq -r '.url // empty')

    if [[ -z "$PROJECT_UID" || ! "$PROJECT_UID" =~ ^[A-Za-z0-9_-]+$ ]]; then
        echo "Error: Memsource upload reported success but returned an invalid project" >&2
        echo "uid: '${PROJECT_UID:-<missing>}'." >&2
        echo "Refusing to send the localization request email without a valid project link." >&2
        exit 1
    fi

    # The url must exactly correspond to the uid (not merely share its prefix) - a
    # mismatch means the response can't be trusted enough to email out.
    EXPECTED_PROJECT_URL="https://cloud.memsource.com/web/project2/show/${PROJECT_UID}"
    if [[ "$PROJECT_URL" != "$EXPECTED_PROJECT_URL" ]]; then
        echo "Error: Memsource upload reported success but the returned url does not" >&2
        echo "match the returned uid (uid: '$PROJECT_UID', url: '${PROJECT_URL:-<missing>}')." >&2
        echo "Refusing to send the localization request email without a valid project link." >&2
        exit 1
    fi

    echo "Created Memsource project: $PROJECT_URL"

    LIVE_EMAIL_BODY=$(
        cat <<EOF
Hi globalization team,

Please translate the attached project for OCP $VERSION, sprint $SPRINT:

  $PROJECT_URL

Languages requested: $TARGET_LANGUAGES

Thanks!
EOF
    )

    echo ""
    echo "=== Step 5: Sending the localization request email ==="
    LIVE_MESSAGE=$(
        cat <<EOF
From: $LIVE_FROM
To: localization-requests@redhat.com
Cc: team-observability-ui@redhat.com
Subject: Translation request: $PROJECT_NAME

$LIVE_EMAIL_BODY
EOF
    )

    if echo "$LIVE_MESSAGE" | "$SENDMAIL_BIN" -f "$LIVE_FROM" localization-requests@redhat.com team-observability-ui@redhat.com; then
        echo "Localization request email submitted to sendmail successfully."
        echo "This confirms local submission only, not confirmed delivery to the recipients' mailboxes."
    else
        echo "Error: sendmail failed to submit the localization request email." >&2
        echo "The Memsource project was created and fully uploaded: $PROJECT_URL" >&2
        echo "Send the request email manually:" >&2
        echo "$LIVE_MESSAGE" >&2
        exit 1
    fi

    echo ""
    echo "=== Live localization request complete ==="
    exit 0
fi

echo ""
echo "=== Step 4: Memsource upload preview (no credentials, no API calls) ==="
# Reads the single source of truth memsource-upload-project.js exports, rather than
# maintaining a second, independent template identifier here.
if ! TEMPLATE_UID=$(node -e '
const { TEMPLATE_UID } = require("./i18n-scripts/memsource-upload-project");
if (typeof TEMPLATE_UID !== "string" || !/^[A-Za-z0-9_-]+$/.test(TEMPLATE_UID)) {
  throw new Error("memsource-upload-project.js exported an invalid template uid: " + JSON.stringify(TEMPLATE_UID));
}
console.log(TEMPLATE_UID);
'); then
    echo "Error: could not load the Memsource template UID from memsource-upload-project.js." >&2
    exit 1
fi
echo "Would create project:"
echo "  Name: $PROJECT_NAME"
echo "  Template UID: $TEMPLATE_UID"
echo "Target languages: $TARGET_LANGUAGES"
echo "Files that would be uploaded:"
find "$WORKDIR/web/po-files" -type f -name '*.po' | sort | while IFS= read -r f; do
    echo "  ${f#"$WORKDIR/web/"}"
done

EMAIL_BODY=$(
    cat <<EOF
Hi globalization team,

Please translate the attached project for OCP $VERSION, sprint $SPRINT:

  <MEMSOURCE_PROJECT_LINK_PLACEHOLDER - no project was created (dry run)>

Languages requested: $TARGET_LANGUAGES

Thanks!
EOF
)

echo ""
echo "=== Step 5: Localization request email preview ==="
cat <<EOF
To: localization-requests@redhat.com
Cc: team-observability-ui@redhat.com
Subject: Translation request: $PROJECT_NAME

$EMAIL_BODY
EOF

if [[ "$TEST_EMAIL_GIVEN" -eq 1 ]]; then
    echo ""
    echo "=== Step 6: Sending test email via sendmail (not to the globalization team) ==="
    TEST_SUBJECT="[TEST - DRY RUN] Translation request: $PROJECT_NAME"
    TEST_MESSAGE=$(
        cat <<EOF
From: $TEST_EMAIL
To: $TEST_EMAIL
Subject: $TEST_SUBJECT

$EMAIL_BODY
EOF
    )

    if echo "$TEST_MESSAGE" | "$SENDMAIL_BIN" -f "$TEST_EMAIL" "$TEST_EMAIL"; then
        echo "Test email submitted to sendmail successfully for $TEST_EMAIL."
        echo "This confirms local submission only, not confirmed delivery to the recipient's mailbox."
    else
        echo "Error: sendmail failed to submit the test email." >&2
        exit 1
    fi
fi

echo ""
echo "=== Dry run complete ==="
echo "Temporary workspace will be removed. No files were created, modified, or removed in the repository."
