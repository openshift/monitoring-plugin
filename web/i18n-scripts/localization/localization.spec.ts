// @vitest-environment node
/* eslint-disable no-console */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LANGUAGES, localeDirFor } from './languages';
import { exportAllPoFiles } from './i18n-to-po';
import { validatePoOutput } from './validate-po-output';
import { parseArgs, runLocalization } from './localization';

const upload = vi.hoisted(() => vi.fn());
vi.mock('./memsource-upload-project', () => ({ run: upload, TEMPLATE_UID: 'fixture-template' }));

const git = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { execFileSync: git, spawn: vi.fn(actual.spawn) };
});
vi.mock('./i18n-to-po', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./i18n-to-po')>();
  return { ...actual, exportAllPoFiles: vi.fn(actual.exportAllPoFiles) };
});
vi.mock('./validate-po-output', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./validate-po-output')>();
  return { ...actual, validatePoOutput: vi.fn(actual.validatePoOutput) };
});

const args = ['-v', '4.21', '-s', '258'];

describe('localization arguments', () => {
  it('defaults to dry run and accepts both explicit aliases', () => {
    for (const extra of [[], ['-n'], ['--dry-run']]) {
      expect(parseArgs([...args, ...extra])).toEqual({
        version: '4.21',
        sprint: '258',
        mode: 'dry-run',
      });
    }
    expect(parseArgs(['-h'])).toBeUndefined();
  });

  it('rejects ambiguous, incomplete and unsupported invocations', () => {
    for (const invalid of [
      [],
      ['-v', '4.21'],
      ['-v', '4', '-s', '258'],
      ['-v', '4.21', '-s', '1\nBcc: bad'],
      [...args, '-s', '2'],
      [...args, '-n', '--dry-run'],
      [...args, '--live'],
      [...args, '--test-email'],
    ]) {
      expect(() => parseArgs(invalid)).toThrow();
    }
  });
});

describe('localization workflow', () => {
  let root: string;
  let output: string[];

  function catalog(dir: string, value: string) {
    const folder = path.join(root, 'locales', dir);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'common.json'), JSON.stringify({ Welcome: value }));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    upload.mockReset();
    git.mockReturnValue('feature/test\n');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected network call')));
    vi.stubEnv('MEMSOURCE_TOKEN', 'fixture-token');
    output = [];
    vi.spyOn(console, 'log').mockImplementation((...parts) => {
      output.push(parts.join(' '));
    });
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'dry-run-test-'));
    // Git is mocked. Only the fixture executable can resolve as sendmail.
    vi.stubEnv('PATH', root);
    catalog('en', 'Welcome');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function expectCleanup() {
    const workspace = vi.mocked(exportAllPoFiles).mock.calls[0]?.[0]?.webRoot;
    if (!workspace) throw new Error('Expected an isolated export.');
    expect(workspace).not.toBe(root);
    expect(fs.existsSync(workspace)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  }

  it('previews the complete validated set without touching repository output', async () => {
    catalog('zh', 'Welcome');
    fs.mkdirSync(path.join(root, 'po-files'));
    fs.writeFileSync(path.join(root, 'po-files', 'stale.po'), 'keep');
    await runLocalization(args, root);
    const preview = output.join('\n');
    expect(preview).toContain(
      '[OCP 4.21] UI Localization monitoring-plugin - Sprint 258/Branch feature/test',
    );
    for (const lang of LANGUAGES) expect(preview).toContain(`po-files/${lang}/common.po`);
    expect(output).toContain('Template UID: fixture-template');
    expect(preview).not.toContain('Live-test project');
    expect(preview).not.toContain('stale.po');
    expect(preview).not.toContain('fixture-token');
    expect(fs.readdirSync(path.join(root, 'po-files'))).toEqual(['stale.po']);
    expect(spawn).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(git).toHaveBeenCalledTimes(1);
    expect(git.mock.calls[0]?.[2].env).not.toHaveProperty('MEMSOURCE_TOKEN');
    expect(validatePoOutput).toHaveBeenCalledOnce();
    expectCleanup();
  });

  const recipient = 'tester+ui@example.org';
  const mailArgs = [...args, '--test-email', recipient];

  it('rejects unsafe and duplicate recipients before git or mail', async () => {
    for (const address of [
      '',
      'bad',
      '-x@example.org',
      'a@b.org,c@d.org',
      'a@b.org\r\nBcc: c@d.org',
      'localization-requests@redhat.com',
      'TEAM-OBSERVABILITY-UI@redhat.com',
    ]) {
      await expect(runLocalization([...args, '--test-email', address], root)).rejects.toThrow();
    }
    await expect(runLocalization([...mailArgs, '--test-email', recipient], root)).rejects.toThrow();
    expect(git).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('submits only the preview body to the explicit recipient with no credentials', async () => {
    vi.stubEnv('MEMSOURCE_USERNAME', 'fixture-user');
    vi.stubEnv('MEMSOURCE_PASSWORD', 'fixture-password');
    const script = `#!/bin/sh
set -eu
[ -z "\${MEMSOURCE_TOKEN-}\${MEMSOURCE_USERNAME-}\${MEMSOURCE_PASSWORD-}" ]
printf '%s\\n' "$@" > "$PATH/args"
/bin/cat > "$PATH/message"
`;
    fs.writeFileSync(path.join(root, 'sendmail'), script, { mode: 0o700 });
    await runLocalization([...mailArgs, '-n'], root);
    expect(spawn).toHaveBeenCalledOnce();
    const envelope = fs.readFileSync(path.join(root, 'args'), 'utf8');
    expect(envelope).toBe(`-f\n${recipient}\n${recipient}\n`);
    const message = fs.readFileSync(path.join(root, 'message'), 'utf8');
    const preview = output.find((line) => line.startsWith('To: '));
    if (!preview) throw new Error('Expected a preview.');
    const subjectAndBody = preview.slice(preview.indexOf('Translation request:'));
    expect(message).toBe(
      `From: ${recipient}\nTo: ${recipient}\nSubject: [TEST - DRY RUN] ${subjectAndBody}\n`,
    );
    const name = '[OCP 4.21] UI Localization monitoring-plugin - Sprint 258/Branch feature/test';
    expect(output).toContain(`Live-test project (--live --test-email): [TEST] ${name}`);
    expect(output).toContain('Live-test template UID: OautKu5Jcyq0hOLcWUQDU7');
    expect(output).toContain('Production preview (--live --live-from):');
    expect(output).toContain(`Would create project: ${name}`);
    expect(output).toContain('Template UID: fixture-template');
    expect(upload).not.toHaveBeenCalled();
    expect(output).toContain('Production email preview (not sent):');
    expect(output).toContain(`Sending test email only to: ${recipient}`);
    expect(output.join('\n')).toContain('Delivery is unconfirmed');
    expectCleanup();
  });

  it('fails clearly if sendmail is missing', async () => {
    await expect(runLocalization(mailArgs, root)).rejects.toThrow(/sendmail: not found/);
    expectCleanup();
  });

  it('reports failed submission without retrying', async () => {
    fs.writeFileSync(path.join(root, 'sendmail'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    await expect(runLocalization(mailArgs, root)).rejects.toThrow(/sendmail failed/);
    expect(spawn).toHaveBeenCalledOnce();
    expectCleanup();
  });

  const liveTest = [...mailArgs, '--live'];
  const live = [...args, '--live', '--live-from', 'sender@example.org'];
  const url = 'https://cloud.memsource.com/web/project2/show/project-1';
  const uploaded = {
    status: 'uploaded' as const,
    uid: 'project-1',
    url,
    languages: Object.fromEntries(LANGUAGES.map((lang) => [lang, ['common']])),
  };

  function installMailer(script = '/bin/cat > "$PATH/live-message"') {
    fs.writeFileSync(path.join(root, 'sendmail'), `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  }

  it('rejects ambiguous live flags and header injection before any work', async () => {
    for (const invalid of [
      [...args, '--live-from', recipient],
      [...live, '--live'],
      [...live, '--live-from', recipient],
      [...live, '-n'],
      [...liveTest, '--dry-run'],
      [...liveTest, '--live-from', recipient],
      [...args, '--live', '--test-email', 'localization-requests@redhat.com'],
      [...args, '--live', '--test-email', 'team-observability-ui@redhat.com'],
      [...live, '--test-email', recipient],
      [...args, '--live', '--live-from', 'a@b.org\nCc: c@d.org'],
    ]) {
      await expect(runLocalization(invalid, root)).rejects.toThrow();
    }
    expect(git).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('requires credentials before beginning live execution', async () => {
    vi.stubEnv('MEMSOURCE_TOKEN', '');
    vi.stubEnv('MEMSOURCE_USERNAME', '');
    vi.stubEnv('MEMSOURCE_PASSWORD', '');
    await expect(runLocalization(live, root)).rejects.toThrow(/credentials/);
    await expect(runLocalization(liveTest, root)).rejects.toThrow(/credentials/);
    expect(git).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('checks for sendmail before uploading', async () => {
    await expect(runLocalization(live, root)).rejects.toThrow(/sendmail: not found/);
    expect(upload).not.toHaveBeenCalled();
    expectCleanup();
  });

  it('skips upload and mail on complete catalogs', async () => {
    for (const lang of LANGUAGES) catalog(localeDirFor(lang), 'Translated');
    await runLocalization(live, root);
    expect(upload).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('never uploads when PO validation fails', async () => {
    installMailer();
    vi.mocked(validatePoOutput).mockReturnValueOnce({ ok: false, languages: {} });
    await expect(runLocalization(live, root)).rejects.toThrow(/validation failed/);
    expect(upload).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expectCleanup();
  });

  it('uses the isolated export and submits one real-format message after success', async () => {
    installMailer();
    upload.mockResolvedValueOnce(uploaded);
    await runLocalization(live, root);
    const workspace = vi.mocked(exportAllPoFiles).mock.calls[0]?.[0]?.webRoot;
    if (!workspace) throw new Error('Missing workspace.');
    expect(upload).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledWith({
      webRoot: workspace,
      poDir: path.join(workspace, 'po-files'),
      templateUid: 'fixture-template',
      name: '[OCP 4.21] UI Localization monitoring-plugin - Sprint 258/Branch feature/test',
    });
    expect(spawn).toHaveBeenCalledOnce();
    expect(vi.mocked(spawn).mock.calls[0]?.[1]).toEqual([
      '-f',
      'sender@example.org',
      'localization-requests@redhat.com',
      'team-observability-ui@redhat.com',
    ]);
    const message = fs.readFileSync(path.join(root, 'live-message'), 'utf8');
    expect(message).toContain('From: sender@example.org\nTo: localization-requests@redhat.com');
    expect(message).toContain('Cc: team-observability-ui@redhat.com\nSubject:');
    expect(message).toContain(url);
    expect(message).not.toMatch(/DRY RUN|PLACEHOLDER|fixture-token/);
    expectCleanup();
  });

  it('creates a test project and sends its verified link only to the test address', async () => {
    installMailer();
    upload.mockResolvedValueOnce(uploaded);
    await runLocalization(liveTest, root);
    const name =
      '[TEST] [OCP 4.21] UI Localization monitoring-plugin - Sprint 258/Branch feature/test';
    expect(upload).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({ name, templateUid: 'OautKu5Jcyq0hOLcWUQDU7' }),
    );
    expect(spawn).toHaveBeenCalledOnce();
    expect(vi.mocked(spawn).mock.calls[0]?.[1]).toEqual(['-f', recipient, recipient]);
    const message = fs.readFileSync(path.join(root, 'live-message'), 'utf8');
    expect(message.split('\n\n')[0]).toBe(
      `From: ${recipient}\nTo: ${recipient}\nSubject: [TEST - LIVE] Translation request: ${name}`,
    );
    expect(message).toContain(url);
    expect(message).not.toMatch(/PLACEHOLDER|@redhat\.com|fixture-token/);
    expectCleanup();
  });

  it.each(['already exists', 'upload failed'])('blocks test mail on %s', async (reason) => {
    installMailer();
    upload.mockRejectedValueOnce(new Error(reason));
    await expect(runLocalization(liveTest, root)).rejects.toThrow(reason);
    expect(upload).toHaveBeenCalledOnce();
    expect(spawn).not.toHaveBeenCalled();
    expectCleanup();
  });

  it('withholds test email when the returned URL differs from the project UID', async () => {
    installMailer();
    upload.mockResolvedValueOnce({ ...uploaded, url: url + '2' });
    await expect(runLocalization(liveTest, root)).rejects.toThrow(/Invalid upload confirmation/);
    expect(spawn).not.toHaveBeenCalled();
    expectCleanup();
  });

  it('keeps live-test recovery instructions isolated from production recipients', async () => {
    installMailer('exit 1');
    upload.mockResolvedValueOnce(uploaded);
    const result = runLocalization(liveTest, root);
    await expect(result).rejects.toThrow(url);
    await expect(result).rejects.toThrow(`To: ${recipient}`);
    await expect(result).rejects.not.toThrow(/@redhat\.com|Cc:|Bcc:/);
    expect(upload).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    expectCleanup();
  });

  it('never mails after an upload failure or no-op', async () => {
    installMailer();
    upload.mockRejectedValueOnce(new Error('partial upload'));
    await expect(runLocalization(live, root)).rejects.toThrow(/partial upload/);
    upload.mockResolvedValueOnce({ status: 'no-pending-translations' });
    await runLocalization(live, root);
    expect(spawn).not.toHaveBeenCalled();
    expectCleanup();
  });

  it('refuses untrusted project links and invalid identifiers', async () => {
    installMailer();
    for (const result of [
      { ...uploaded, url: 'https://example.org/project-1' },
      { ...uploaded, uid: 'a/b' },
      { ...uploaded, url: url + '2' },
    ]) {
      upload.mockResolvedValueOnce(result);
      await expect(runLocalization(live, root)).rejects.toThrow(/Invalid upload confirmation/);
    }
    expect(spawn).not.toHaveBeenCalled();
    expectCleanup();
  });

  it('preserves the project link after mail failure and never retries', async () => {
    installMailer('exit 1');
    upload.mockResolvedValueOnce(uploaded);
    await expect(runLocalization(live, root)).rejects.toThrow(url);
    expect(upload).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    expectCleanup();
  });

  it('skips export if the catalogs are complete', async () => {
    for (const lang of LANGUAGES) catalog(localeDirFor(lang), 'Translated');
    await runLocalization(mailArgs, root);
    expect(spawn).not.toHaveBeenCalled();
    expect(exportAllPoFiles).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('No pending translations');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects detached HEAD and linked locale files', async () => {
    git.mockReturnValueOnce('\n');
    await expect(runLocalization(args, root)).rejects.toThrow(/branch/);
    fs.symlinkSync('common.json', path.join(root, 'locales', 'en', 'link.json'));
    await expect(runLocalization(args, root)).rejects.toThrow(/Unsupported locale entry/);
    expect(exportAllPoFiles).not.toHaveBeenCalled();
  });

  it('stops on skipped or failed exports', async () => {
    vi.mocked(exportAllPoFiles)
      .mockResolvedValueOnce({ status: 'skipped', reason: 'missing' })
      .mockResolvedValueOnce({ status: 'failed', error: 'invalid' });
    await expect(runLocalization(args, root)).rejects.toThrow(/missing/);
    expectCleanup();
    vi.mocked(exportAllPoFiles).mockClear();
    await expect(runLocalization(args, root)).rejects.toThrow(/invalid/);
    expectCleanup();
    expect(validatePoOutput).not.toHaveBeenCalled();
  });

  it('never previews a failed validation', async () => {
    vi.mocked(validatePoOutput).mockReturnValueOnce({ ok: false, languages: {} });
    await expect(runLocalization(mailArgs, root)).rejects.toThrow(/validation failed/);
    expect(spawn).not.toHaveBeenCalled();
    expect(output.join('\n')).not.toContain('Would create project');
    expectCleanup();
  });
});
