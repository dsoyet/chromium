import { createHash } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { basename, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { ExtensionRunner } from 'wxt';

const browserNames = ['115chrome.exe', '115Browser.exe', '115.exe'];

export function findBrowser() {
  const explicit = process.env.GALLERY_BROWSER;
  const candidates: string[] = [];
  if (explicit) candidates.push(resolve(explicit));
  else {
    for (const base of [
      process.env.LOCALAPPDATA,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
    ]) {
      if (!base) continue;
      for (const dir of ['115Chrome', '115Browser']) {
        for (const exe of browserNames) {
          candidates.push(
            resolve(base, dir, 'Application', exe),
            resolve(base, dir, exe),
          );
        }
      }
    }
  }
  const browser = candidates.find(
    (path) =>
      /\.exe$/i.test(path) &&
      statSync(path, { throwIfNoEntry: false })?.isFile(),
  );
  if (!browser)
    throw new Error('Set GALLERY_BROWSER to the 115 browser executable.');
  return browser;
}

function checkBrowserClosed(executable: string) {
  const names = [basename(executable), ...browserNames].map((name) =>
    name.toLowerCase(),
  );
  const tasks = execFileSync('tasklist.exe', ['/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  for (const line of tasks.split(/\r?\n/)) {
    const image = /^"([^"]+)"/.exec(line)?.[1];
    if (image && names.includes(image.toLowerCase()))
      throw new Error(
        '115 Browser is already running. Exit 115 Browser normally, including background processes, then retry.',
      );
  }
}

function browserProfile(manual: boolean) {
  const override = !manual && process.env.GALLERY_USER_DATA_DIR;
  const userData = override
    ? resolve(override)
    : resolve(process.env.LOCALAPPDATA!, '115Chrome', 'User Data');
  const state = resolve(userData, 'Local State');
  if (!statSync(state, { throwIfNoEntry: false })?.isFile())
    throw new Error('115 Browser User Data directory not found: ' + userData);
  const profile: unknown = manual
    ? 'Default'
    : process.env.GALLERY_PROFILE_DIRECTORY ||
      JSON.parse(readFileSync(state, 'utf8')).profile?.last_used ||
      'Default';
  if (
    typeof profile !== 'string' ||
    /[\\/:]/.test(profile) ||
    profile === '.' ||
    profile === '..' ||
    !statSync(resolve(userData, profile, 'Preferences'), {
      throwIfNoEntry: false,
    })?.isFile()
  )
    throw new Error(
      manual
        ? 'Existing 115 Browser Default profile required.'
        : 'Set GALLERY_PROFILE_DIRECTORY to an existing profile folder name.',
    );
  return { userData, profile };
}

export const extension = resolve('.output/chrome-mv3');

// Chromium derives the unpacked extension ID from the absolute Windows path.
const extensionId = createHash('sha256')
  .update(extension, 'utf16le')
  .digest('hex')
  .slice(0, 32)
  .replace(/./g, (x) => String.fromCharCode(97 + parseInt(x, 16)));
export const galleryPage = 'chrome-extension://' + extensionId + '/local.html';

export function browserArgs(
  executable: string,
  directory: string | undefined,
  manual = false,
) {
  checkBrowserClosed(executable);
  const { userData, profile } = browserProfile(manual);
  return [
    '--user-data-dir=' + userData,
    '--profile-directory=' + profile,
    ...(directory ? ['--load-extension=' + resolve(directory)] : []),
    '--no-first-run',
    '--no-default-browser-check',
  ];
}

export function galleryRunner(directory?: string): ExtensionRunner {
  const executable = findBrowser();
  const port = Number(process.env.GALLERY_CDP_PORT || 9335);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Invalid Gallery CDP port.');
  const endpoint = 'http://127.0.0.1:' + port;
  let child: ChildProcess | undefined;
  let address: string | undefined;

  async function debuggerUrl() {
    const response = await fetch(endpoint + '/json/version', {
      signal: AbortSignal.timeout(1000),
    });
    const body = (await response.json()) as { webSocketDebuggerUrl?: string };
    return body.webSocketDebuggerUrl;
  }

  return {
    async openBrowser() {
      if (child && child.exitCode === null) return;
      const args = browserArgs(executable, directory);
      if (await debuggerUrl().catch(() => undefined))
        throw new Error('Gallery CDP port is already in use.');
      address = undefined;
      child = spawn(
        executable,
        [
          ...args,
          '--remote-debugging-address=127.0.0.1',
          '--remote-debugging-port=' + port,
          directory
            ? '--app=https://115.com/storage/allfiles'
            : '--app=https://115.com/storage/allfiles#gallery-official',
        ],
        { stdio: 'ignore', windowsHide: false },
      );
      await once(child, 'spawn');
      for (let attempt = 0; attempt < 24; attempt++) {
        address = await debuggerUrl().catch(() => undefined);
        if (child.exitCode !== null) break;
        if (address) return;
        await setTimeout(250);
      }
      throw new Error(
        '115 did not expose local CDP. Close 115 Browser and check the profile and browser executable before retrying.',
      );
    },
    async closeBrowser() {
      const running = child;
      child = undefined;
      if (!running || running.exitCode !== null || !address) return;
      try {
        // Only address the browser session that this runner started.
        const socket = new WebSocket(address);
        try {
          await Promise.race([
            once(socket, 'open'),
            setTimeout(1500).then(() => {
              throw new Error('CDP timeout');
            }),
          ]);
          socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
          await Promise.race([once(running, 'exit'), setTimeout(3500)]);
        } finally {
          socket.close();
        }
      } catch {
        // The browser may have closed before CDP could attach.
      }
      if (running.exitCode === null)
        throw new Error(
          'Close 115 Browser manually before restarting development.',
        );
    },
  };
}
