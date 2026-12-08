import type {
  SearchAccountInfo,
  SearchAccountSummary,
  SearchConversationInput,
  SearchConversationRecord,
  SearchHit,
  SearchMatchSnippet,
  SearchMessage,
  SearchPlatform,
  SearchQueryParams,
  SearchQueryResult,
  SearchRole,
  SearchStats,
} from './types';
import { buildRecordKey } from './types';

const DB_NAME = 'VoyagerMultiAccountSearch';
const DB_VERSION = 1;
const RECORDS_STORE = 'records';
const ACCOUNTS_STORE = 'accounts';
const SNIPPET_RADIUS = 70;
const MAX_SNIPPETS_PER_HIT = 3;

let dbPromise: Promise<IDBDatabase> | null = null;

export function resetSearchDbForTests(): void {
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RECORDS_STORE)) {
        const records = db.createObjectStore(RECORDS_STORE, { keyPath: 'key' });
        records.createIndex('platform', 'platform', { unique: false });
        records.createIndex('accountKey', 'accountKey', { unique: false });
        records.createIndex('updateTime', 'updateTime', { unique: false });
      }
      if (!db.objectStoreNames.contains(ACCOUNTS_STORE)) {
        const accounts = db.createObjectStore(ACCOUNTS_STORE, { keyPath: 'accountKey' });
        accounts.createIndex('platform', 'platform', { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Failed to open search IndexedDB'));
    };
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function sanitizeMessages(raw: unknown): SearchMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: SearchMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Partial<SearchMessage>;
    const text = typeof candidate.text === 'string' ? candidate.text.trim() : '';
    if (!text) continue;
    const role: SearchRole = candidate.role === 'user' ? 'user' : 'assistant';
    out.push({
      id: typeof candidate.id === 'string' ? candidate.id : String(out.length),
      role,
      text,
      ...(typeof candidate.time === 'number' &&
      Number.isFinite(candidate.time) &&
      candidate.time > 0
        ? { time: candidate.time }
        : {}),
    });
  }
  return out;
}

export async function upsertAccountConversations(
  account: SearchAccountInfo,
  items: readonly SearchConversationInput[],
): Promise<number> {
  const db = await openDb();
  const tx = db.transaction([RECORDS_STORE, ACCOUNTS_STORE], 'readwrite');
  const recordsStore = tx.objectStore(RECORDS_STORE);
  const accountsStore = tx.objectStore(ACCOUNTS_STORE);

  accountsStore.put({ ...account, lastSyncAt: Date.now() });

  let written = 0;
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id) continue;
    const record: SearchConversationRecord = {
      key: buildRecordKey(account.platform, account.accountKey, item.id),
      platform: account.platform,
      accountKey: account.accountKey,
      id: item.id,
      title: typeof item.title === 'string' ? item.title : '',
      url: typeof item.url === 'string' ? item.url : '',
      updateTime:
        typeof item.updateTime === 'number' && Number.isFinite(item.updateTime)
          ? item.updateTime
          : 0,
      messages: sanitizeMessages(item.messages),
    };
    recordsStore.put(record);
    written++;
  }
  await txDone(tx);
  return written;
}

export async function deleteAccountConversations(
  platform: SearchPlatform,
  accountKey: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(RECORDS_STORE, 'readwrite');
  const store = tx.objectStore(RECORDS_STORE);
  for (const id of ids) {
    if (id) store.delete(buildRecordKey(platform, accountKey, id));
  }
  await txDone(tx);
}

export async function getSyncedAccountMeta(accountKey: string): Promise<Record<string, number>> {
  const db = await openDb();
  const tx = db.transaction(RECORDS_STORE, 'readonly');
  const index = tx.objectStore(RECORDS_STORE).index('accountKey');
  const meta: Record<string, number> = {};
  await new Promise<void>((resolve, reject) => {
    const req = index.openCursor(IDBKeyRange.only(accountKey));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      const rec = cursor.value as SearchConversationRecord;
      meta[rec.id] = rec.updateTime || 0;
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return meta;
}

export async function clearAccountData(accountKey: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([RECORDS_STORE, ACCOUNTS_STORE], 'readwrite');
  const recordsStore = tx.objectStore(RECORDS_STORE);
  const index = recordsStore.index('accountKey');
  await new Promise<void>((resolve, reject) => {
    const req = index.openKeyCursor(IDBKeyRange.only(accountKey));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      recordsStore.delete(cursor.primaryKey);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  tx.objectStore(ACCOUNTS_STORE).delete(accountKey);
  await txDone(tx);
}

async function readAccountsMap(
  aliases: Readonly<Record<string, string>>,
): Promise<{ accounts: Map<string, SearchAccountSummary>; counts: Map<string, number> }> {
  const db = await openDb();
  const tx = db.transaction([ACCOUNTS_STORE, RECORDS_STORE], 'readonly');
  const accounts = new Map<string, SearchAccountSummary>();
  const counts = new Map<string, number>();

  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore(ACCOUNTS_STORE).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      const info = cursor.value as SearchAccountInfo;
      accounts.set(info.accountKey, {
        ...info,
        alias: aliases[info.accountKey] ?? null,
        count: 0,
      });
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore(RECORDS_STORE).index('accountKey').openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      const key = String(cursor.key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  for (const [key, count] of counts) {
    const entry = accounts.get(key);
    if (entry) entry.count = count;
  }

  return { accounts, counts };
}

export async function getSearchStats(
  aliases: Readonly<Record<string, string>>,
): Promise<SearchStats> {
  const { accounts } = await readAccountsMap(aliases);
  const byPlatform: Record<SearchPlatform, number> = { gemini: 0, chatgpt: 0, claude: 0 };
  let total = 0;
  const list = [...accounts.values()].sort((a, b) => b.lastSyncAt - a.lastSyncAt);
  for (const acct of list) {
    byPlatform[acct.platform] = (byPlatform[acct.platform] ?? 0) + acct.count;
    total += acct.count;
  }
  return { total, byPlatform, accounts: list };
}

function normalizeTerms(raw: readonly string[] | undefined): string[] {
  if (!raw) return [];
  return raw.map((t) => t.trim().toLowerCase()).filter(Boolean);
}

function splitQueryTerms(query: string, exact: boolean): string[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];
  return exact ? [trimmed] : trimmed.split(/\s+/).filter(Boolean);
}

function buildSnippet(text: string, term: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const idx = compact.toLowerCase().indexOf(term);
  if (idx < 0) return compact.slice(0, SNIPPET_RADIUS * 2);
  const start = Math.max(0, idx - SNIPPET_RADIUS);
  const end = Math.min(compact.length, idx + term.length + SNIPPET_RADIUS);
  return `${start > 0 ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}

export function matchRecord(
  record: SearchConversationRecord,
  params: {
    requiredTerms: readonly string[];
    excludeTerms: readonly string[];
    titlesOnly: boolean;
    roleFilter: 'all' | SearchRole;
  },
): { matchCount: number; titleMatched: boolean; snippets: SearchMatchSnippet[] } | null {
  const titleLower = (record.title || '').toLowerCase();
  const eligibleMessages = params.titlesOnly
    ? []
    : record.messages.filter((m) => params.roleFilter === 'all' || m.role === params.roleFilter);

  const searchableParts = [titleLower, ...eligibleMessages.map((m) => m.text.toLowerCase())];
  const combined = searchableParts.join('\n');

  for (const excluded of params.excludeTerms) {
    if (combined.includes(excluded)) return null;
  }

  if (params.requiredTerms.length === 0) {
    const firstMsg = eligibleMessages[0];
    return {
      matchCount: 0,
      titleMatched: false,
      snippets: firstMsg ? [{ role: firstMsg.role, text: firstMsg.text.slice(0, 160) }] : [],
    };
  }

  for (const term of params.requiredTerms) {
    if (!combined.includes(term)) return null;
  }

  const titleMatched = params.requiredTerms.some((term) => titleLower.includes(term));
  const snippets: SearchMatchSnippet[] = [];
  let matchCount = titleMatched ? 1 : 0;

  for (const msg of eligibleMessages) {
    const lower = msg.text.toLowerCase();
    const matchedTerm = params.requiredTerms.find((term) => lower.includes(term));
    if (!matchedTerm) continue;
    matchCount++;
    if (snippets.length < MAX_SNIPPETS_PER_HIT) {
      snippets.push({ role: msg.role, text: buildSnippet(msg.text, matchedTerm) });
    }
  }

  if (snippets.length === 0 && titleMatched && record.title) {
    snippets.push({ role: 'title', text: record.title });
  }

  return { matchCount: Math.max(1, matchCount), titleMatched, snippets };
}

export async function queryConversations(
  params: SearchQueryParams,
  aliases: Readonly<Record<string, string>>,
): Promise<SearchQueryResult> {
  const requiredTerms = [
    ...splitQueryTerms(params.query ?? '', params.exact === true),
    ...normalizeTerms(params.includeTerms),
  ];
  const excludeTerms = normalizeTerms(params.excludeTerms);
  const titlesOnly = params.titlesOnly === true;
  const roleFilter = params.roleFilter ?? 'all';
  const limit = params.limit && params.limit > 0 ? params.limit : 100;
  const platformSet =
    params.platforms && params.platforms.length > 0 ? new Set(params.platforms) : null;
  const accountSet =
    params.accountKeys && params.accountKeys.length > 0 ? new Set(params.accountKeys) : null;

  const { accounts } = await readAccountsMap(aliases);
  const db = await openDb();
  const index = db
    .transaction(RECORDS_STORE, 'readonly')
    .objectStore(RECORDS_STORE)
    .index('updateTime');

  const hits: SearchHit[] = [];
  let totalMatched = 0;

  await new Promise<void>((resolve, reject) => {
    const req = index.openCursor(null, 'prev');
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      const rec = cursor.value as SearchConversationRecord;
      if (
        (!platformSet || platformSet.has(rec.platform)) &&
        (!accountSet || accountSet.has(rec.accountKey))
      ) {
        const matched = matchRecord(rec, { requiredTerms, excludeTerms, titlesOnly, roleFilter });
        if (matched) {
          totalMatched++;
          if (hits.length < limit) {
            hits.push({
              key: rec.key,
              platform: rec.platform,
              accountKey: rec.accountKey,
              id: rec.id,
              title: rec.title,
              url: rec.url,
              updateTime: rec.updateTime,
              matchCount: matched.matchCount,
              titleMatched: matched.titleMatched,
              snippets: matched.snippets,
              account: accounts.get(rec.accountKey) ?? null,
            });
          }
        }
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });

  return { hits, totalMatched, highlightTerms: requiredTerms };
}
