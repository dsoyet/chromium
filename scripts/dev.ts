import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { browserArgs, extension, findBrowser, galleryPage } from './runner';

const executable = findBrowser();
const args = browserArgs(executable, extension, true);
async function launch(target: string) {
  const child = spawn(executable, [...args, target], {
    stdio: 'ignore',
    detached: true,
  });
  await once(child, 'spawn');
  child.unref();
  return child;
}

// Opening local.html during cold startup can race unpacked extension registration.
const browser = await launch('--no-startup-window');
await setTimeout(2000);
if (browser.exitCode !== null)
  throw Error('115 Browser exited before Gallery could open.');
await launch(galleryPage);
