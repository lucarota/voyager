import { detectAccountContextFromDocument } from '@/core/services/AccountIsolationService';

import {
  MULTI_SEARCH_MESSAGES,
  type SearchAccountPayload,
  type SearchConversationInput,
  type SearchMessage,
  type SearchPlatform,
} from './types';

const BATCH_SIZE = 20;
const DETAIL_STAGGER_MS = 220;
const MAX_LIST_PAGES = 50;
const MAX_DETAILS_PER_SWEEP = 250;

function hostFetch(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, { credentials: 'include', ...init });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function toTimestampMs(value: unknown): number {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
    const num = Number(value);
    return Number.isFinite(num) ? (num > 4e9 ? num : num * 1000) : 0;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 4e9 ? value : Math.round(value * 1000);
  }
  return 0;
}

async function fetchSyncedMeta(account: SearchAccountPayload): Promise<Record<string, number>> {
  try {
    const res = (await chrome.runtime.sendMessage({
      type: MULTI_SEARCH_MESSAGES.getSyncedMeta,
      payload: { account },
    })) as { ok?: boolean; meta?: Record<string, number> } | undefined;
    return res?.ok && res.meta ? res.meta : {};
  } catch {
    return {};
  }
}

async function upsertBatch(
  account: SearchAccountPayload,
  records: SearchConversationInput[],
): Promise<void> {
  if (records.length === 0) return;
  try {
    await chrome.runtime.sendMessage({
      type: MULTI_SEARCH_MESSAGES.upsert,
      payload: { account, records },
    });
  } catch {
    // Ignore transient context invalidation.
  }
}

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

// ---------------------------------------------------------------------------
// ChatGPT
// ---------------------------------------------------------------------------

interface ChatGptMappingNode {
  parent?: string | null;
  children?: string[];
  message?: {
    id?: string;
    author?: { role?: string };
    create_time?: number;
    metadata?: { is_visually_hidden_from_conversation?: boolean };
    content?: { parts?: unknown[]; text?: string };
  } | null;
}

export function extractChatGptMessages(
  mapping: Record<string, ChatGptMappingNode> | undefined,
  currentNode?: string | null,
): SearchMessage[] {
  if (!mapping || typeof mapping !== 'object') return [];
  let orderedIds: string[] = [];
  if (currentNode && mapping[currentNode]) {
    const seen = new Set<string>();
    let cur: string | null | undefined = currentNode;
    while (cur && mapping[cur] && !seen.has(cur)) {
      seen.add(cur);
      orderedIds.unshift(cur);
      cur = mapping[cur].parent;
    }
  } else {
    orderedIds = Object.keys(mapping);
  }

  const messages: SearchMessage[] = [];
  for (const nodeId of orderedIds) {
    const msg = mapping[nodeId]?.message;
    if (!msg) continue;
    const role = msg.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if (msg.metadata?.is_visually_hidden_from_conversation === true) continue;
    let text = '';
    if (Array.isArray(msg.content?.parts)) {
      text = msg.content.parts
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && 'text' in part) {
            const val = (part as { text?: unknown }).text;
            return typeof val === 'string' ? val : '';
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
    } else if (typeof msg.content?.text === 'string') {
      text = msg.content.text;
    }
    text = text.trim();
    if (!text) continue;
    messages.push({
      id: msg.id || nodeId,
      role,
      text,
      time: toTimestampMs(msg.create_time) || undefined,
    });
  }
  return messages;
}

async function syncChatGpt(signal: AbortSignal): Promise<void> {
  const sessionRes = await hostFetch('https://chatgpt.com/api/auth/session', { signal });
  if (!sessionRes.ok) return;
  const session = (await sessionRes.json()) as {
    accessToken?: string;
    user?: { email?: string; name?: string };
    account?: { id?: string };
  };
  if (!session.accessToken) return;

  const workspaceId = readCookie('_account') || session.account?.id || null;
  const account: SearchAccountPayload = {
    email: session.user?.email ?? null,
    label: session.user?.email ?? session.user?.name ?? null,
    workspaceId: workspaceId && workspaceId !== 'personal' ? workspaceId : null,
  };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.accessToken}`,
  };
  if (workspaceId) headers['Chatgpt-Account-Id'] = workspaceId;

  const knownMeta = await fetchSyncedMeta(account);
  const toFetch: Array<{ id: string; title: string; updateTime: number; gizmoId?: string }> = [];
  const seen = new Set<string>();

  for (const archived of [false, true]) {
    for (let page = 0; page < MAX_LIST_PAGES && !signal.aborted; page++) {
      const offset = page * 100;
      const url = `https://chatgpt.com/backend-api/conversations?offset=${offset}&limit=100&order=updated${archived ? '&is_archived=true' : ''}`;
      const res = await hostFetch(url, { headers, signal });
      if (!res.ok) break;
      const data = (await res.json()) as {
        items?: Array<{ id?: string; title?: string; update_time?: unknown; gizmo_id?: string }>;
      };
      const items = Array.isArray(data.items) ? data.items : [];
      if (items.length === 0) break;

      let staleCount = 0;
      for (const item of items) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        const updateTime = toTimestampMs(item.update_time);
        const known = knownMeta[item.id];
        if (known !== undefined && updateTime <= known) {
          staleCount++;
          continue;
        }
        toFetch.push({
          id: item.id,
          title: item.title || '',
          updateTime,
          gizmoId: typeof item.gizmo_id === 'string' ? item.gizmo_id : undefined,
        });
      }
      if (items.length < 100 || staleCount === items.length) break;
      await sleep(DETAIL_STAGGER_MS, signal);
    }
  }

  let batch: SearchConversationInput[] = [];
  let fetched = 0;
  for (const item of toFetch) {
    if (signal.aborted || fetched >= MAX_DETAILS_PER_SWEEP) break;
    try {
      const res = await hostFetch(`https://chatgpt.com/backend-api/conversation/${item.id}`, {
        headers,
        signal,
      });
      if (res.status === 429) {
        await sleep(3000, signal);
        continue;
      }
      if (!res.ok) continue;
      const detail = (await res.json()) as {
        title?: string;
        update_time?: unknown;
        current_node?: string;
        mapping?: Record<string, ChatGptMappingNode>;
      };
      const url = item.gizmoId
        ? `https://chatgpt.com/g/${item.gizmoId}/c/${item.id}`
        : `https://chatgpt.com/c/${item.id}`;
      batch.push({
        id: item.id,
        title: detail.title || item.title,
        url,
        updateTime: toTimestampMs(detail.update_time) || item.updateTime,
        messages: extractChatGptMessages(detail.mapping, detail.current_node),
      });
      fetched++;
      if (batch.length >= BATCH_SIZE) {
        await upsertBatch(account, batch);
        batch = [];
      }
    } catch {
      if (signal.aborted) break;
    }
    await sleep(DETAIL_STAGGER_MS, signal);
  }
  if (batch.length > 0) await upsertBatch(account, batch);
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

interface ClaudeMessageRaw {
  uuid?: string;
  sender?: string;
  text?: string;
  created_at?: string;
  content?: Array<{ type?: string; text?: string }>;
}

export function extractClaudeMessages(raw: ClaudeMessageRaw[] | undefined): SearchMessage[] {
  if (!Array.isArray(raw)) return [];
  const messages: SearchMessage[] = [];
  for (const msg of raw) {
    const role = msg.sender === 'human' ? 'user' : 'assistant';
    let text = typeof msg.text === 'string' ? msg.text : '';
    if (!text && Array.isArray(msg.content)) {
      text = msg.content
        .map((block) => (typeof block?.text === 'string' ? block.text : ''))
        .filter(Boolean)
        .join('\n');
    }
    text = text.trim();
    if (!text) continue;
    messages.push({
      id: msg.uuid || String(messages.length),
      role,
      text,
      time: toTimestampMs(msg.created_at) || undefined,
    });
  }
  return messages;
}

async function syncClaude(signal: AbortSignal): Promise<void> {
  const [accountRes, orgsRes] = await Promise.all([
    hostFetch('https://claude.ai/api/account', { signal }).catch(() => null),
    hostFetch('https://claude.ai/api/organizations', { signal }),
  ]);
  if (!orgsRes.ok) return;
  const orgs = (await orgsRes.json()) as Array<{
    uuid?: string;
    name?: string;
    capabilities?: string[];
  }>;
  const org =
    (Array.isArray(orgs) &&
      (orgs.find((o) => o?.uuid && o.capabilities?.includes('chat')) ??
        orgs.find((o) => o?.uuid))) ||
    null;
  if (!org?.uuid) return;

  let email: string | null = null;
  let fullName: string | null = null;
  if (accountRes?.ok) {
    const acctData = (await accountRes.json().catch(() => null)) as {
      email_address?: string;
      full_name?: string;
    } | null;
    email = acctData?.email_address ?? null;
    fullName = acctData?.full_name ?? null;
  }

  const account: SearchAccountPayload = {
    email,
    label: email ?? fullName ?? org.name ?? null,
    workspaceId: org.uuid,
  };
  const knownMeta = await fetchSyncedMeta(account);
  const toFetch: Array<{ id: string; title: string; updateTime: number }> = [];

  for (let page = 0; page < MAX_LIST_PAGES && !signal.aborted; page++) {
    const offset = page * 100;
    const url = `https://claude.ai/api/organizations/${encodeURIComponent(org.uuid)}/chat_conversations_v2?limit=100&offset=${offset}&consistency=eventual`;
    const res = await hostFetch(url, { signal });
    if (!res.ok) break;
    const data = (await res.json()) as
      | Array<{ uuid?: string; name?: string; updated_at?: string }>
      | {
          data?: Array<{ uuid?: string; name?: string; updated_at?: string }>;
          items?: Array<{ uuid?: string; name?: string; updated_at?: string }>;
          conversations?: Array<{ uuid?: string; name?: string; updated_at?: string }>;
          has_more?: boolean;
        };
    const items = Array.isArray(data)
      ? data
      : (data.data ?? data.items ?? data.conversations ?? []);
    if (items.length === 0) break;

    let staleCount = 0;
    for (const item of items) {
      if (!item.uuid) continue;
      const updateTime = toTimestampMs(item.updated_at);
      const known = knownMeta[item.uuid];
      if (known !== undefined && updateTime <= known) {
        staleCount++;
        continue;
      }
      toFetch.push({ id: item.uuid, title: item.name || '', updateTime });
    }
    const hasMore =
      !Array.isArray(data) && typeof data.has_more === 'boolean'
        ? data.has_more
        : items.length >= 100;
    if (!hasMore || staleCount === items.length) break;
    await sleep(DETAIL_STAGGER_MS, signal);
  }

  let batch: SearchConversationInput[] = [];
  let fetched = 0;
  for (const item of toFetch) {
    if (signal.aborted || fetched >= MAX_DETAILS_PER_SWEEP) break;
    try {
      const url = `https://claude.ai/api/organizations/${encodeURIComponent(org.uuid)}/chat_conversations/${encodeURIComponent(item.id)}?tree=True&rendering_mode=messages&render_all_tools=true`;
      const res = await hostFetch(url, { signal });
      if (res.status === 429) {
        await sleep(3000, signal);
        continue;
      }
      if (!res.ok) continue;
      const detail = (await res.json()) as {
        name?: string;
        updated_at?: string;
        chat_messages?: ClaudeMessageRaw[];
      };
      batch.push({
        id: item.id,
        title: detail.name || item.title,
        url: `https://claude.ai/chat/${item.id}`,
        updateTime: toTimestampMs(detail.updated_at) || item.updateTime,
        messages: extractClaudeMessages(detail.chat_messages),
      });
      fetched++;
      if (batch.length >= BATCH_SIZE) {
        await upsertBatch(account, batch);
        batch = [];
      }
    } catch {
      if (signal.aborted) break;
    }
    await sleep(DETAIL_STAGGER_MS, signal);
  }
  if (batch.length > 0) await upsertBatch(account, batch);
}

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

interface GeminiTokens {
  csrfToken: string;
  sessionId: string;
  buildLabel: string;
  email: string | null;
}

function parseGeminiTokensFromHtml(html: string): GeminiTokens | null {
  const csrfToken = html.match(/SNlM0e["\s]*:["\s]*"([^"]+)"/)?.[1];
  const sessionId = html.match(/FdrFJe["\s]*:["\s]*"([^"]+)"/)?.[1];
  const buildLabel = html.match(/cfb2h["\s]*:["\s]*"([^"]+)"/)?.[1];
  const email = html.match(/oPEP7c["\s]*:["\s]*"([^"@]+@[^"]+)"/)?.[1] ?? null;
  return csrfToken && sessionId && buildLabel ? { csrfToken, sessionId, buildLabel, email } : null;
}

async function resolveGeminiTokens(
  routePrefix: string,
  signal: AbortSignal,
): Promise<GeminiTokens | null> {
  for (const script of Array.from(document.scripts)) {
    const content = script.textContent;
    if (content && content.includes('SNlM0e')) {
      const parsed = parseGeminiTokensFromHtml(content);
      if (parsed) return parsed;
    }
  }
  try {
    const res = await hostFetch(`https://gemini.google.com${routePrefix}/app`, { signal });
    if (!res.ok) return null;
    return parseGeminiTokensFromHtml(await res.text());
  } catch {
    return null;
  }
}

let geminiReqCounter = 100000;

async function callGeminiRpc(
  rpcId: string,
  payload: string,
  sourcePath: string,
  routePrefix: string,
  tokens: GeminiTokens,
  signal: AbortSignal,
): Promise<unknown> {
  const query = new URLSearchParams({
    rpcids: rpcId,
    'source-path': `${routePrefix}${sourcePath}`,
    bl: tokens.buildLabel,
    'f.sid': tokens.sessionId,
    hl: 'en',
    _reqid: String(geminiReqCounter++),
    rt: 'c',
  });
  const url = `https://gemini.google.com${routePrefix}/_/BardChatUi/data/batchexecute?${query.toString()}`;
  const fReq = JSON.stringify([[[rpcId, payload, null, 'generic']]]);
  const res = await hostFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'X-Same-Domain': '1',
    },
    body: `f.req=${encodeURIComponent(fReq)}&at=${encodeURIComponent(tokens.csrfToken)}`,
    signal,
  });
  if (!res.ok) throw new Error(`Gemini RPC ${rpcId} failed: ${res.status}`);
  const text = (await res.text()).replace(/^\)\]\}'\n?/, '');
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^\d+$/.test(line)) continue;
    try {
      const parsed = JSON.parse(line);
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (
          Array.isArray(entry) &&
          entry[0] === 'wrb.fr' &&
          entry[1] === rpcId &&
          typeof entry[2] === 'string'
        ) {
          return JSON.parse(entry[2]);
        }
      }
    } catch {
      // Skip non-JSON chunk markers.
    }
  }
  return null;
}

export function extractGeminiMessages(data: unknown): SearchMessage[] {
  if (!Array.isArray(data) || !Array.isArray(data[0])) return [];
  const turns = data[0] as unknown[];
  const messages: SearchMessage[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!Array.isArray(turn)) continue;
    const turnId =
      Array.isArray(turn[0]) && typeof turn[0][1] === 'string' ? turn[0][1] : String(i);
    const userNode = turn[2];
    const userText =
      Array.isArray(userNode) && Array.isArray(userNode[0]) && typeof userNode[0][0] === 'string'
        ? userNode[0][0]
        : Array.isArray(userNode) && typeof userNode[0] === 'string'
          ? userNode[0]
          : '';
    if (userText.trim()) {
      messages.push({ id: `${turnId}_user`, role: 'user', text: userText.trim() });
    }
    const modelNode = turn[3];
    if (Array.isArray(modelNode) && Array.isArray(modelNode[0]) && Array.isArray(modelNode[0][0])) {
      const candidate = modelNode[0][0][1];
      const modelText =
        typeof candidate === 'string'
          ? candidate
          : Array.isArray(candidate) && typeof candidate[0] === 'string'
            ? candidate[0]
            : '';
      if (modelText.trim()) {
        messages.push({ id: `${turnId}_model`, role: 'assistant', text: modelText.trim() });
      }
    }
  }
  return messages;
}

async function syncGemini(signal: AbortSignal): Promise<void> {
  const ctx = detectAccountContextFromDocument(location.href, document);
  const routePrefix = ctx.routeUserId ? `/u/${ctx.routeUserId}` : '';
  const tokens = await resolveGeminiTokens(routePrefix, signal);
  if (!tokens) return;

  const email = ctx.email ?? tokens.email;
  const account: SearchAccountPayload = {
    email,
    routeUserId: ctx.routeUserId ?? '0',
    label: email ?? (ctx.routeUserId ? `Gemini /u/${ctx.routeUserId}` : 'Gemini'),
  };
  const knownMeta = await fetchSyncedMeta(account);
  const toFetch: Array<{ id: string; title: string; updateTime: number }> = [];
  const seen = new Set<string>();

  let cursor: string | null = null;
  for (let page = 0; page < MAX_LIST_PAGES && !signal.aborted; page++) {
    const payload = cursor === null ? '[]' : JSON.stringify([100, cursor, [0, null, 1]]);
    let data: unknown;
    try {
      data = await callGeminiRpc('MaZiqc', payload, '/app', routePrefix, tokens, signal);
    } catch {
      break;
    }
    const rows = Array.isArray(data) && Array.isArray(data[2]) ? (data[2] as unknown[]) : [];
    if (rows.length === 0) break;

    let staleCount = 0;
    for (const row of rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) continue;
      const id = row[0];
      if (seen.has(id)) continue;
      seen.add(id);
      const title = typeof row[1] === 'string' ? row[1].trim() : '';
      const tsArr = row[5];
      const updateTime =
        Array.isArray(tsArr) && typeof tsArr[0] === 'number' ? toTimestampMs(tsArr[0]) : 0;
      const known = knownMeta[id];
      if (known !== undefined && updateTime <= known) {
        staleCount++;
        continue;
      }
      toFetch.push({ id, title, updateTime });
    }
    cursor = Array.isArray(data) && typeof data[1] === 'string' && data[1] ? data[1] : null;
    if (!cursor || staleCount === rows.length) break;
    await sleep(DETAIL_STAGGER_MS, signal);
  }

  let batch: SearchConversationInput[] = [];
  let fetched = 0;
  for (const item of toFetch) {
    if (signal.aborted || fetched >= MAX_DETAILS_PER_SWEEP) break;
    try {
      const bareId = item.id.replace(/^c_/, '');
      const rpcIdArg = item.id.startsWith('c_') ? item.id : `c_${item.id}`;
      const detail = await callGeminiRpc(
        'hNvQHb',
        JSON.stringify([rpcIdArg, 100000, null, 1, [0], [4], null, 1]),
        `/app/${encodeURIComponent(bareId)}`,
        routePrefix,
        tokens,
        signal,
      );
      batch.push({
        id: item.id,
        title: item.title,
        url: `https://gemini.google.com${routePrefix}/app/${encodeURIComponent(bareId)}`,
        updateTime: item.updateTime,
        messages: extractGeminiMessages(detail),
      });
      fetched++;
      if (batch.length >= BATCH_SIZE) {
        await upsertBatch(account, batch);
        batch = [];
      }
    } catch {
      if (signal.aborted) break;
    }
    await sleep(DETAIL_STAGGER_MS, signal);
  }
  if (batch.length > 0) await upsertBatch(account, batch);
}

export async function runPlatformSync(
  platform: SearchPlatform,
  signal: AbortSignal,
): Promise<void> {
  if (platform === 'chatgpt') await syncChatGpt(signal);
  else if (platform === 'claude') await syncClaude(signal);
  else if (platform === 'gemini') await syncGemini(signal);
}
