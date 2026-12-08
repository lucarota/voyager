import browser from 'webextension-polyfill';

import {
  clearAccountData,
  deleteAccountConversations,
  getSearchStats,
  getSyncedAccountMeta,
  queryConversations,
  upsertAccountConversations,
} from './db';
import {
  ACCOUNT_ALIASES_STORAGE_KEY,
  MULTI_SEARCH_MESSAGES,
  OPEN_SEARCH_COMMAND,
  SEARCH_PAGE_PATH,
  type SearchAccountInfo,
  type SearchAccountPayload,
  type SearchConversationInput,
  type SearchPlatform,
  type SearchQueryParams,
  buildAccountKey,
} from './types';

function detectPlatformFromSender(sender: chrome.runtime.MessageSender): SearchPlatform | null {
  const raw = sender.tab?.url || sender.url;
  if (!raw) return null;
  try {
    const { hostname, protocol } = new URL(raw);
    if (protocol !== 'https:') return null;
    if (hostname === 'gemini.google.com') return 'gemini';
    if (hostname === 'chatgpt.com' || hostname === 'chat.openai.com') return 'chatgpt';
    if (hostname === 'claude.ai') return 'claude';
    return null;
  } catch {
    return null;
  }
}

function isTrustedExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || typeof sender.url !== 'string') return false;
  try {
    return sender.url.startsWith(chrome.runtime.getURL(''));
  } catch {
    return false;
  }
}

interface FirefoxContainerMeta {
  containerId: string | null;
  containerName: string | null;
  containerColor: string | null;
}

interface FirefoxContextualIdentitiesApi {
  get(id: string): Promise<{ name?: string; color?: string }>;
}

function getContextualIdentitiesApi(): FirefoxContextualIdentitiesApi | null {
  const candidate = Reflect.get(browser, 'contextualIdentities');
  if (
    candidate &&
    typeof candidate === 'object' &&
    'get' in candidate &&
    typeof candidate.get === 'function'
  ) {
    return candidate as FirefoxContextualIdentitiesApi;
  }
  return null;
}

async function resolveContainerMeta(
  sender: chrome.runtime.MessageSender,
): Promise<FirefoxContainerMeta> {
  const tab = sender.tab as (chrome.tabs.Tab & { cookieStoreId?: string }) | undefined;
  const cookieStoreId = tab?.cookieStoreId;
  if (!cookieStoreId || cookieStoreId === 'firefox-default') {
    return { containerId: null, containerName: null, containerColor: null };
  }
  try {
    const api = getContextualIdentitiesApi();
    if (api) {
      const identity = await api.get(cookieStoreId);
      return {
        containerId: cookieStoreId,
        containerName: identity?.name ?? cookieStoreId,
        containerColor: identity?.color ?? null,
      };
    }
  } catch {
    // Container API unavailable or container removed; keep raw cookieStoreId.
  }
  return { containerId: cookieStoreId, containerName: cookieStoreId, containerColor: null };
}

async function resolveAccountInfo(
  platform: SearchPlatform,
  sender: chrome.runtime.MessageSender,
  payload: SearchAccountPayload | undefined,
): Promise<SearchAccountInfo> {
  const container = await resolveContainerMeta(sender);
  const email =
    typeof payload?.email === 'string' && payload.email.trim()
      ? payload.email.trim().toLowerCase()
      : null;
  const routeUserId =
    typeof payload?.routeUserId === 'string' && payload.routeUserId ? payload.routeUserId : null;
  const workspaceId =
    typeof payload?.workspaceId === 'string' && payload.workspaceId ? payload.workspaceId : null;
  const accountKey = buildAccountKey(platform, {
    email,
    routeUserId,
    workspaceId,
    containerId: container.containerId,
  });
  const label =
    (typeof payload?.label === 'string' && payload.label.trim()) ||
    email ||
    container.containerName ||
    (routeUserId ? `/u/${routeUserId}` : platform);

  return {
    accountKey,
    platform,
    email,
    label,
    routeUserId,
    workspaceId,
    containerId: container.containerId,
    containerName: container.containerName,
    containerColor: container.containerColor,
    lastSyncAt: Date.now(),
  };
}

async function readAliases(): Promise<Record<string, string>> {
  try {
    const res = await chrome.storage.local.get(ACCOUNT_ALIASES_STORAGE_KEY);
    const raw = res?.[ACCOUNT_ALIASES_STORAGE_KEY];
    return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function writeAlias(accountKey: string, alias: string): Promise<Record<string, string>> {
  const current = await readAliases();
  const trimmed = alias.trim();
  if (trimmed) current[accountKey] = trimmed;
  else delete current[accountKey];
  await chrome.storage.local.set({ [ACCOUNT_ALIASES_STORAGE_KEY]: current });
  return current;
}

export async function openMultiSearchPage(): Promise<void> {
  const url = chrome.runtime.getURL(SEARCH_PAGE_PATH);
  try {
    const tabs = await chrome.tabs.query({ url });
    const existing = tabs[0];
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId !== undefined) {
        await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      }
      return;
    }
  } catch {
    // Fall through to opening a new tab.
  }
  await chrome.tabs.create({ url });
}

async function openConversationTab(url: string, containerId?: string | null): Promise<void> {
  if (!/^https:\/\//i.test(url)) return;
  if (containerId && containerId !== 'firefox-default') {
    try {
      await (
        browser.tabs.create as (
          opts: browser.Tabs.CreateCreatePropertiesType & { cookieStoreId?: string },
        ) => Promise<browser.Tabs.Tab>
      )({ url, cookieStoreId: containerId });
      return;
    } catch {
      // Fall back to default container / Chrome tab if container no longer exists.
    }
  }
  await chrome.tabs.create({ url });
}

export function registerMultiSearchCommands(): void {
  chrome.commands?.onCommand?.addListener((command) => {
    if (command === OPEN_SEARCH_COMMAND) {
      void openMultiSearchPage();
    }
  });
}

export function handleMultiSearchRuntimeMessage(
  message: { type?: string; payload?: unknown },
  sender: chrome.runtime.MessageSender,
): Promise<unknown> | null {
  switch (message.type) {
    case MULTI_SEARCH_MESSAGES.openPage:
      return openMultiSearchPage().then(() => ({ ok: true }));

    case MULTI_SEARCH_MESSAGES.getSyncedMeta: {
      const platform = detectPlatformFromSender(sender);
      if (!platform) return Promise.resolve({ ok: false, error: 'unsupported origin' });
      const payload = (message.payload ?? {}) as { account?: SearchAccountPayload };
      return resolveAccountInfo(platform, sender, payload.account).then(async (account) => ({
        ok: true,
        accountKey: account.accountKey,
        meta: await getSyncedAccountMeta(account.accountKey),
      }));
    }

    case MULTI_SEARCH_MESSAGES.upsert: {
      const platform = detectPlatformFromSender(sender);
      if (!platform) return Promise.resolve({ ok: false, error: 'unsupported origin' });
      const payload = (message.payload ?? {}) as {
        account?: SearchAccountPayload;
        records?: SearchConversationInput[];
      };
      return resolveAccountInfo(platform, sender, payload.account).then(async (account) => {
        const count = await upsertAccountConversations(account, payload.records ?? []);
        return { ok: true, count, accountKey: account.accountKey };
      });
    }

    case MULTI_SEARCH_MESSAGES.delete: {
      const platform = detectPlatformFromSender(sender);
      if (!platform) return Promise.resolve({ ok: false, error: 'unsupported origin' });
      const payload = (message.payload ?? {}) as {
        account?: SearchAccountPayload;
        ids?: string[];
      };
      return resolveAccountInfo(platform, sender, payload.account).then(async (account) => {
        await deleteAccountConversations(platform, account.accountKey, payload.ids ?? []);
        return { ok: true };
      });
    }

    case MULTI_SEARCH_MESSAGES.query: {
      if (!isTrustedExtensionSender(sender))
        return Promise.resolve({ ok: false, error: 'forbidden' });
      const params = (message.payload ?? {}) as SearchQueryParams;
      return readAliases().then(async (aliases) => ({
        ok: true,
        result: await queryConversations(params, aliases),
      }));
    }

    case MULTI_SEARCH_MESSAGES.stats: {
      if (!isTrustedExtensionSender(sender))
        return Promise.resolve({ ok: false, error: 'forbidden' });
      return readAliases().then(async (aliases) => ({
        ok: true,
        stats: await getSearchStats(aliases),
      }));
    }

    case MULTI_SEARCH_MESSAGES.setAlias: {
      if (!isTrustedExtensionSender(sender))
        return Promise.resolve({ ok: false, error: 'forbidden' });
      const { accountKey, alias } = (message.payload ?? {}) as {
        accountKey?: string;
        alias?: string;
      };
      if (!accountKey) return Promise.resolve({ ok: false, error: 'missing accountKey' });
      return writeAlias(accountKey, alias ?? '').then((aliases) => ({ ok: true, aliases }));
    }

    case MULTI_SEARCH_MESSAGES.clearAccount: {
      if (!isTrustedExtensionSender(sender))
        return Promise.resolve({ ok: false, error: 'forbidden' });
      const { accountKey } = (message.payload ?? {}) as { accountKey?: string };
      if (!accountKey) return Promise.resolve({ ok: false, error: 'missing accountKey' });
      return clearAccountData(accountKey).then(() => ({ ok: true }));
    }

    case MULTI_SEARCH_MESSAGES.openResult: {
      if (!isTrustedExtensionSender(sender))
        return Promise.resolve({ ok: false, error: 'forbidden' });
      const { url, containerId } = (message.payload ?? {}) as {
        url?: string;
        containerId?: string | null;
      };
      if (!url) return Promise.resolve({ ok: false, error: 'missing url' });
      return openConversationTab(url, containerId).then(() => ({ ok: true }));
    }

    default:
      return null;
  }
}
