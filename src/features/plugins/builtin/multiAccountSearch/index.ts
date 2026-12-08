import type { PluginScope } from '../../runtime/pluginScope';
import { runPlatformSync } from './syncers';
import type { SearchPlatform } from './types';

const INITIAL_DELAY_MS = 2500;
const SYNC_COOLDOWN_MS = 60_000;

function detectPlatform(hostname: string): SearchPlatform | null {
  if (hostname === 'gemini.google.com') return 'gemini';
  if (hostname === 'chatgpt.com' || hostname === 'chat.openai.com') return 'chatgpt';
  if (hostname === 'claude.ai') return 'claude';
  return null;
}

export function activateMultiAccountSearch(scope: PluginScope): void {
  const platform = detectPlatform(location.hostname);
  if (!platform) return;

  const controller = new AbortController();
  let inFlight = false;
  let lastSyncAt = 0;

  const triggerSync = (force = false) => {
    if (controller.signal.aborted || inFlight) return;
    if (!force && Date.now() - lastSyncAt < SYNC_COOLDOWN_MS) return;
    inFlight = true;
    void runPlatformSync(platform, controller.signal)
      .catch(() => {
        // Network or auth error; next visibility/interval sweep retries quietly.
      })
      .finally(() => {
        inFlight = false;
        lastSyncAt = Date.now();
      });
  };

  const initialTimer = setTimeout(() => triggerSync(true), INITIAL_DELAY_MS);
  const intervalTimer = setInterval(() => {
    if (document.visibilityState === 'visible') triggerSync(false);
  }, SYNC_COOLDOWN_MS * 3);

  const onVisibility = () => {
    if (document.visibilityState === 'visible') triggerSync(false);
  };
  document.addEventListener('visibilitychange', onVisibility);

  scope.effect(
    () => () => {
      controller.abort();
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    },
    'multi-account-search',
  );
}
