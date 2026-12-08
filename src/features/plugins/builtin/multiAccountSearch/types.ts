export type SearchPlatform = 'gemini' | 'chatgpt' | 'claude';

export type SearchRole = 'user' | 'assistant';

export interface SearchMessage {
  id: string;
  role: SearchRole;
  text: string;
  time?: number;
}

export interface SearchAccountInfo {
  accountKey: string;
  platform: SearchPlatform;
  email: string | null;
  label: string;
  routeUserId?: string | null;
  containerId?: string | null;
  containerName?: string | null;
  containerColor?: string | null;
  workspaceId?: string | null;
  lastSyncAt: number;
}

export interface SearchAccountSummary extends SearchAccountInfo {
  alias: string | null;
  count: number;
}

export interface SearchConversationInput {
  id: string;
  title: string;
  url: string;
  updateTime: number;
  messages: SearchMessage[];
}

export interface SearchConversationRecord extends SearchConversationInput {
  key: string;
  platform: SearchPlatform;
  accountKey: string;
}

export interface SearchAccountPayload {
  email?: string | null;
  label?: string | null;
  routeUserId?: string | null;
  workspaceId?: string | null;
}

export interface SearchQueryParams {
  query?: string;
  platforms?: SearchPlatform[];
  accountKeys?: string[];
  titlesOnly?: boolean;
  exact?: boolean;
  includeTerms?: string[];
  excludeTerms?: string[];
  roleFilter?: 'all' | SearchRole;
  limit?: number;
}

export interface SearchMatchSnippet {
  role: SearchRole | 'title';
  text: string;
}

export interface SearchHit {
  key: string;
  platform: SearchPlatform;
  accountKey: string;
  id: string;
  title: string;
  url: string;
  updateTime: number;
  matchCount: number;
  titleMatched: boolean;
  snippets: SearchMatchSnippet[];
  account: SearchAccountSummary | null;
}

export interface SearchQueryResult {
  hits: SearchHit[];
  totalMatched: number;
  highlightTerms: string[];
}

export interface SearchStats {
  total: number;
  byPlatform: Record<SearchPlatform, number>;
  accounts: SearchAccountSummary[];
}

export const MULTI_ACCOUNT_SEARCH_PLUGIN_ID = 'voyager.multi-account-search';
export const SEARCH_PAGE_PATH = 'src/pages/search/index.html';
export const OPEN_SEARCH_COMMAND = 'open-multi-account-search';
export const ACCOUNT_ALIASES_STORAGE_KEY = 'gvMultiSearchAliases';

export const MULTI_SEARCH_MESSAGES = {
  upsert: 'gv.multiSearch.upsert',
  delete: 'gv.multiSearch.delete',
  getSyncedMeta: 'gv.multiSearch.getSyncedMeta',
  query: 'gv.multiSearch.query',
  stats: 'gv.multiSearch.stats',
  setAlias: 'gv.multiSearch.setAlias',
  clearAccount: 'gv.multiSearch.clearAccount',
  openResult: 'gv.multiSearch.openResult',
  openPage: 'gv.multiSearch.openPage',
} as const;

export const MULTI_SEARCH_MESSAGE_TYPES: readonly string[] = Object.values(MULTI_SEARCH_MESSAGES);

export function buildAccountKey(
  platform: SearchPlatform,
  opts: {
    email?: string | null;
    routeUserId?: string | null;
    workspaceId?: string | null;
    containerId?: string | null;
  },
): string {
  const parts: string[] = [platform];
  if (opts.containerId && opts.containerId !== 'firefox-default') {
    parts.push(`ct:${opts.containerId}`);
  }
  const email = opts.email?.trim().toLowerCase();
  if (email) {
    parts.push(`em:${email}`);
  } else if (opts.routeUserId) {
    parts.push(`u:${opts.routeUserId}`);
  }
  if (opts.workspaceId) {
    parts.push(`ws:${opts.workspaceId}`);
  }
  if (parts.length === 1) parts.push('default');
  return parts.join('|');
}

export function buildRecordKey(platform: SearchPlatform, accountKey: string, id: string): string {
  return `${platform}:${accountKey}:${id}`;
}
