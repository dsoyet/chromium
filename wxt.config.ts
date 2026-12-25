import { defineConfig } from 'wxt';
import { cloud115Runner } from './scripts/runner';

export default defineConfig({
  modules: ['@wxt-dev/module-solid', '@wxt-dev/unocss'],
  manifestVersion: 3,

  // Two dev servers would overwrite the same unpacked extension directory.
  dev: { server: { port: 3000, strictPort: true } },
  manifest: {
    name: 'Gallery',
    action: { default_title: 'Open 115 Cloud Explorer' },
    minimum_chrome_version: '125',
    permissions: ['storage', 'alarms'],
    web_accessible_resources: [
      { resources: ['local.html'], matches: ['https://115.com/*'] },
    ],
    host_permissions: [
      'https://*.115.com/*',
      'https://cdnfhnfile.115cdn.net/*',
      'https://fhnfile.oss-cn-shenzhen.aliyuncs.com/*',
    ],
  },
  vite: () => ({ build: { target: 'chrome125' } }),
  hooks: {
    'vite:devServer:extendConfig'(config) {
      // Keep lazy Babylon shader chunks separate from other Vite runs.
      config.cacheDir = 'node_modules/.vite-cloud115-dev';
    },
    'config:resolved'(wxt) {
      if (wxt.config.command === 'serve') {
        wxt.runner = cloud115Runner(wxt.config.outDir);
      }
    },
  },
});
