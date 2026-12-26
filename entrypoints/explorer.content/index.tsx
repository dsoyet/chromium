import { observe } from '@violentmonkey/dom';
import { render } from 'solid-js/web';
import { createSignal, Show } from 'solid-js';
import { browser } from 'wxt/browser';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import OfficialPlayer from '../../components/OfficialPlayer';
import {
  fileRoute,
  nativeFolder,
  officialHash,
  playbackUrl,
} from '../../lib/model';
import { readLegacyCover } from '../../lib/legacy-cover-cache';
import 'virtual:uno.css';
import './style.css';

const instance = globalThis as typeof globalThis & {
  galleryUnmount?: () => void;
};
export default defineContentScript({
  matches: ['https://115.com/storage/*'],
  allFrames: true,
  world: 'ISOLATED',
  runAt: 'document_start',
  cssInjectionMode: 'ui',
  async main(ctx) {
    instance.galleryUnmount?.();
    // 115 can normalize the URL before the document finishes loading.
    if (fileRoute(location.href) && location.hash === officialHash)
      sessionStorage.setItem(officialHash, '1');
    if (document.readyState === 'loading')
      await new Promise<void>((resolve) =>
        document.addEventListener('DOMContentLoaded', () => resolve(), {
          once: true,
        }),
      );
    let mounted = false;
    let href = '';
    let frame: HTMLIFrameElement | undefined;
    let port: MessagePort | undefined;
    let id = '';
    const [official, setOfficial] = createSignal(false);
    const [player, setPlayer] = createSignal<string>();
    const ui = await createShadowRootUi(ctx, {
      name: 'gallery-explorer',
      position: 'inline',
      anchor: 'html',
      onMount(container) {
        return render(
          () => (
            <Show
              when={!official()}
              fallback={
                <button
                  class="open-explorer explorer-theme"
                  onClick={() => {
                    sessionStorage.removeItem(officialHash);
                    if (location.hash === officialHash)
                      history.replaceState(
                        history.state,
                        '',
                        location.pathname + location.search,
                      );
                    setOfficial(false);
                    sync();
                  }}
                >
                  打开 Explorer
                </button>
              }
            >
              <iframe
                ref={(el) => {
                  frame = el;
                  id = crypto.randomUUID();
                  el.src = browser.runtime.getURL('/local.html') + '#' + id;
                }}
                title="Gallery Explorer"
                allow="autoplay; fullscreen; picture-in-picture"
                style="display:block;position:fixed;inset:0;border:0;width:100%;height:100%;z-index:2147483500"
              />
              <Show when={player()} keyed>
                {(url) => (
                  <OfficialPlayer
                    url={url}
                    onClose={() => setPlayer(undefined)}
                  />
                )}
              </Show>
            </Show>
          ),
          container,
        );
      },
      onRemove(dispose) {
        dispose?.();
      },
    });
    if (ctx.isInvalid) return;
    function attach(msg: unknown) {
      if (
        !frame?.isConnected ||
        !msg ||
        typeof msg !== 'object' ||
        !('type' in msg) ||
        msg.type !== 'explorer:attach' ||
        !('id' in msg) ||
        msg.id !== id ||
        !('challenge' in msg)
      )
        return;
      const channel = new MessageChannel();
      port?.close();
      port = channel.port1;
      port.onmessage = ({ data, ports }) => {
        if (/^\d+$/.test(data.fid) && ports[0]) {
          const reply = ports[0];
          void readLegacyCover(data.fid).then((image) => {
            reply.postMessage(image);
            reply.close();
          });
        } else if (typeof data.play === 'string')
          setPlayer(playbackUrl(data.play));
        else if (
          typeof data.official === 'string' &&
          /^\d+$/.test(data.official)
        ) {
          sessionStorage.setItem(officialHash, '1');
          location.assign(nativeFolder(data.official) + officialHash);
          sync();
        }
      };
      frame.contentWindow?.postMessage(
        { challenge: msg.challenge, url: location.href },
        new URL(browser.runtime.getURL('/local.html')).origin,
        [channel.port2],
      );
    }
    browser.runtime.onMessage.addListener(attach);
    function reset() {
      port?.close();
      port = undefined;
      frame = undefined;
      setPlayer(undefined);
    }
    function sync() {
      const active = fileRoute(location.href);
      if (mounted && (!active || !ui.shadowHost.isConnected)) {
        reset();
        ui.remove();
        mounted = false;
      }
      if (!active) return;
      if (!mounted || href !== location.href) {
        href = location.href;
        if (location.hash === officialHash)
          sessionStorage.setItem(officialHash, '1');
        const hidden = sessionStorage.getItem(officialHash) === '1';
        if (hidden) reset();
        setOfficial(hidden);
        if (!mounted) {
          ui.mount();
          mounted = true;
        } else port?.postMessage(href);
      }
    }
    const unobserve = observe(document.documentElement, sync, {
      childList: true,
    });
    ctx.addEventListener(window, 'wxt:locationchange', () =>
      ctx.setTimeout(sync, 0),
    );
    ctx.addEventListener(window, 'popstate', sync);
    ctx.addEventListener(window, 'hashchange', sync);
    function dispose() {
      unobserve();
      browser.runtime.onMessage.removeListener(attach);
      reset();
      if (mounted) ui.remove();
      if (instance.galleryUnmount === dispose) delete instance.galleryUnmount;
    }
    instance.galleryUnmount = dispose;
    ctx.onInvalidated(dispose);
    sync();
  },
});
