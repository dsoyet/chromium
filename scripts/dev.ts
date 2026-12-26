import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { browserArgs, extension, findBrowser, galleryPage } from './runner';

const executable = findBrowser();
const args = browserArgs(executable, extension, true);

// Chromium 125's updater enumerates registered extensions, including unpacked
// ones. Their MV3 workers need not be running during a windowless startup.
const browser = spawn(
  executable,
  [
    ...args,
    '--no-startup-window',
    '--enable-logging=stderr',
    '--vmodule=extension_updater=2',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'], detached: true },
);
const lines = createInterface({ input: browser.stderr });
const id = new URL(galleryPage).hostname;
try {
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () =>
        reject(
          Error(
            'Timed out waiting for Gallery registration. Close 115 Browser before retrying.',
          ),
        ),
      30000,
    );
    lines.once('close', () => {
      clearTimeout(timeout);
      reject(Error('115 Browser exited before Gallery could open.'));
    });
    browser.once('error', reject);
    lines.on('line', (line) => {
      if (
        line.includes('extension_updater.cc') &&
        line.includes('Extension ' + id + ' ')
      )
        resolve();
    });
  });
} finally {
  lines.close();
  browser.stderr.destroy();
  browser.unref();
}
const app = spawn(executable, [...args, '--app=' + galleryPage], {
  stdio: 'ignore',
  detached: true,
});
await once(app, 'spawn');
app.unref();
