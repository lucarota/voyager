import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  Check,
  Copy,
  ExternalLink,
  Pencil,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  MULTI_ACCOUNT_SEARCH_PLUGIN_ID,
  MULTI_SEARCH_MESSAGES,
  type SearchAccountSummary,
  type SearchHit,
  type SearchPlatform,
  type SearchQueryResult,
  type SearchRole,
  type SearchStats,
} from '@/features/plugins/builtin/multiAccountSearch/types';
import { PLUGIN_CONTENT_SCRIPT_SYNC_MESSAGE } from '@/features/plugins/runtime/messages';
import { isPluginEnabled } from '@/features/plugins/storage/pluginDefaults';
import { loadPluginState, setPluginEnabled } from '@/features/plugins/storage/pluginState';
import { cn } from '@/lib/utils';

const PLATFORM_LABELS: Record<SearchPlatform, string> = {
  gemini: 'Gemini',
  chatgpt: 'ChatGPT',
  claude: 'Claude',
};

const PLATFORM_COLORS: Record<SearchPlatform, string> = {
  gemini: 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30',
  chatgpt: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  claude: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
};

const CONTAINER_DOT_COLORS: Record<string, string> = {
  blue: '#37adff',
  turquoise: '#00c79a',
  green: '#51cd00',
  yellow: '#ffcb00',
  orange: '#ff9f00',
  red: '#ff613d',
  pink: '#ff4bda',
  purple: '#af51f5',
  toolbar: '#888888',
};

function useSystemDarkScheme(): void {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.classList.toggle('dark', media.matches);
      document.documentElement.dataset.gvScheme = media.matches ? 'dark' : 'light';
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlighted(text: string, terms: readonly string[]): ReactNode {
  const unique = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (unique.length === 0) return text;
  const regex = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? <mark key={idx}>{part}</mark> : <span key={idx}>{part}</span>,
  );
}

function formatDate(ts: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

function formatAccountPrimary(account: SearchAccountSummary): string {
  return account.alias || account.email || account.label;
}

function parseTermsInput(raw: string): string[] {
  return raw
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function SearchPage() {
  useSystemDarkScheme();

  const [query, setQuery] = useState('');
  const [selectedPlatform, setSelectedPlatform] = useState<'all' | SearchPlatform>('all');
  const [selectedAccountKey, setSelectedAccountKey] = useState<string>('all');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [titlesOnly, setTitlesOnly] = useState(false);
  const [exact, setExact] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'all' | SearchRole>('all');
  const [includeRaw, setIncludeRaw] = useState('');
  const [excludeRaw, setExcludeRaw] = useState('');

  const [stats, setStats] = useState<SearchStats>({
    total: 0,
    byPlatform: { gemini: 0, chatgpt: 0, claude: 0 },
    accounts: [],
  });
  const [result, setResult] = useState<SearchQueryResult>({
    hits: [],
    totalMatched: 0,
    highlightTerms: [],
  });
  const [loading, setLoading] = useState(false);
  const [pluginOn, setPluginOn] = useState<boolean | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmClearKey, setConfirmClearKey] = useState<string | null>(null);
  const [editingAccountKey, setEditingAccountKey] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    void loadPluginState().then((state) => {
      setPluginOn(isPluginEnabled(state, MULTI_ACCOUNT_SEARCH_PLUGIN_ID));
    });
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: MULTI_SEARCH_MESSAGES.stats,
      })) as { ok?: boolean; stats?: SearchStats } | undefined;
      if (res?.ok && res.stats) setStats(res.stats);
    } catch {
      // Extension context error ignored.
    }
  }, []);

  const runSearch = useCallback(async () => {
    setLoading(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: MULTI_SEARCH_MESSAGES.query,
        payload: {
          query,
          platforms: selectedPlatform === 'all' ? undefined : [selectedPlatform],
          accountKeys: selectedAccountKey === 'all' ? undefined : [selectedAccountKey],
          titlesOnly,
          exact,
          roleFilter,
          includeTerms: parseTermsInput(includeRaw),
          excludeTerms: parseTermsInput(excludeRaw),
          limit: 120,
        },
      })) as { ok?: boolean; result?: SearchQueryResult } | undefined;
      if (res?.ok && res.result) setResult(res.result);
    } finally {
      setLoading(false);
    }
  }, [
    query,
    selectedPlatform,
    selectedAccountKey,
    titlesOnly,
    exact,
    roleFilter,
    includeRaw,
    excludeRaw,
  ]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void runSearch();
    }, 140);
    return () => clearTimeout(timer);
  }, [runSearch]);

  const handleTogglePlugin = async () => {
    const next = !pluginOn;
    await setPluginEnabled(MULTI_ACCOUNT_SEARCH_PLUGIN_ID, next);
    setPluginOn(next);
    void chrome.runtime.sendMessage({ type: PLUGIN_CONTENT_SCRIPT_SYNC_MESSAGE }).catch(() => {});
  };

  const handleSaveAlias = async (accountKey: string) => {
    await chrome.runtime.sendMessage({
      type: MULTI_SEARCH_MESSAGES.setAlias,
      payload: { accountKey, alias: aliasDraft },
    });
    setEditingAccountKey(null);
    await Promise.all([loadStats(), runSearch()]);
  };

  const handleClearAccount = async (account: SearchAccountSummary) => {
    if (confirmClearKey !== account.accountKey) {
      setConfirmClearKey(account.accountKey);
      return;
    }
    setConfirmClearKey(null);
    await chrome.runtime.sendMessage({
      type: MULTI_SEARCH_MESSAGES.clearAccount,
      payload: { accountKey: account.accountKey },
    });
    if (selectedAccountKey === account.accountKey) setSelectedAccountKey('all');
    await Promise.all([loadStats(), runSearch()]);
  };

  const handleOpenHit = async (hit: SearchHit) => {
    await chrome.runtime.sendMessage({
      type: MULTI_SEARCH_MESSAGES.openResult,
      payload: {
        url: hit.url,
        containerId: hit.account?.containerId ?? null,
      },
    });
  };

  const handleCopyUrl = async (hit: SearchHit) => {
    try {
      await navigator.clipboard.writeText(hit.url);
      setCopiedKey(hit.key);
      setTimeout(() => setCopiedKey((cur) => (cur === hit.key ? null : cur)), 1500);
    } catch {
      // Clipboard unavailable.
    }
  };

  const filteredAccounts = useMemo(
    () =>
      selectedPlatform === 'all'
        ? stats.accounts
        : stats.accounts.filter((a) => a.platform === selectedPlatform),
    [stats.accounts, selectedPlatform],
  );

  const hasAdvancedActive =
    titlesOnly ||
    exact ||
    roleFilter !== 'all' ||
    includeRaw.trim() !== '' ||
    excludeRaw.trim() !== '';

  return (
    <main className="gv-search bg-background text-foreground min-h-screen">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Search className="text-primary h-6 w-6" aria-hidden="true" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Multi-Account AI Search</h1>
            <p className="text-muted-foreground text-xs">
              {stats.total} indexed chats across {stats.accounts.length} account(s)
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {pluginOn !== null && (
            <Button
              variant={pluginOn ? 'outline' : 'default'}
              size="sm"
              onClick={() => void handleTogglePlugin()}
            >
              {pluginOn ? 'Indexing: On' : 'Enable Indexing'}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void Promise.all([loadStats(), runSearch()])}
          >
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </header>

      {pluginOn === false && (
        <div className="border-border bg-card mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm">
          <span>
            Auto-indexing is currently off. Enable it to index Gemini, ChatGPT, and Claude chats
            locally as you visit each account.
          </span>
          <Button size="sm" onClick={() => void handleTogglePlugin()}>
            Enable Multi-Account Search
          </Button>
        </div>
      )}

      <div className="gv-search-layout">
        <aside className="gv-search-sidebar space-y-5">
          <div className="space-y-2">
            <h2 className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
              Platforms
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'gemini', 'chatgpt', 'claude'] as const).map((plat) => {
                const count = plat === 'all' ? stats.total : stats.byPlatform[plat];
                const active = selectedPlatform === plat;
                return (
                  <button
                    key={plat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedPlatform(plat);
                      setSelectedAccountKey('all');
                    }}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-card hover:bg-accent',
                    )}
                  >
                    {plat === 'all' ? 'All' : PLATFORM_LABELS[plat]} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                Accounts ({filteredAccounts.length})
              </h2>
              {selectedAccountKey !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedAccountKey('all')}
                  className="text-primary text-xs hover:underline"
                >
                  Show all
                </button>
              )}
            </div>

            {filteredAccounts.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                No accounts indexed yet. Visit Gemini, ChatGPT, or Claude with indexing enabled.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {filteredAccounts.map((acct) => {
                  const active = selectedAccountKey === acct.accountKey;
                  const editing = editingAccountKey === acct.accountKey;
                  const dotColor = acct.containerColor
                    ? (CONTAINER_DOT_COLORS[acct.containerColor] ?? '#888')
                    : null;
                  return (
                    <li
                      key={acct.accountKey}
                      className={cn(
                        'rounded-lg border p-2 text-xs transition-colors',
                        active ? 'border-primary bg-primary/10' : 'border-border bg-card',
                      )}
                    >
                      {editing ? (
                        <form
                          className="flex items-center gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleSaveAlias(acct.accountKey);
                          }}
                        >
                          <input
                            type="text"
                            value={aliasDraft}
                            onChange={(e) => setAliasDraft(e.target.value)}
                            placeholder="Account alias..."
                            className="border-input bg-background min-w-0 flex-1 rounded border px-2 py-1 text-xs"
                          />
                          <button
                            type="submit"
                            title="Save alias"
                            className="hover:bg-accent rounded p-1"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Cancel"
                            onClick={() => setEditingAccountKey(null)}
                            className="hover:bg-accent rounded p-1"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedAccountKey(active ? 'all' : acct.accountKey)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 text-[10px] font-semibold',
                                  PLATFORM_COLORS[acct.platform],
                                )}
                              >
                                {PLATFORM_LABELS[acct.platform]}
                              </span>
                              <span className="text-muted-foreground ml-auto text-[11px]">
                                {acct.count}
                              </span>
                            </div>
                            <div className="mt-1 truncate font-medium">
                              {formatAccountPrimary(acct)}
                            </div>
                            {acct.alias && acct.email && (
                              <div className="text-muted-foreground truncate text-[11px]">
                                {acct.email}
                              </div>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              {acct.containerName && (
                                <span className="border-border inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]">
                                  {dotColor && (
                                    <span
                                      className="h-2 w-2 rounded-full"
                                      style={{ backgroundColor: dotColor }}
                                    />
                                  )}
                                  {acct.containerName}
                                </span>
                              )}
                              {acct.platform === 'gemini' && acct.routeUserId && (
                                <span className="border-border rounded border px-1.5 py-0.5 text-[10px]">
                                  /u/{acct.routeUserId}
                                </span>
                              )}
                            </div>
                          </button>
                          <div className="flex shrink-0 flex-col gap-0.5">
                            <button
                              type="button"
                              title="Edit alias"
                              onClick={() => {
                                setEditingAccountKey(acct.accountKey);
                                setAliasDraft(acct.alias ?? '');
                              }}
                              className="text-muted-foreground hover:text-foreground rounded p-1"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              title={
                                confirmClearKey === acct.accountKey
                                  ? 'Click again to confirm clearing this account'
                                  : 'Clear account cache'
                              }
                              onClick={() => void handleClearAccount(acct)}
                              className={cn(
                                'rounded p-1',
                                confirmClearKey === acct.accountKey
                                  ? 'bg-destructive/15 text-destructive'
                                  : 'text-muted-foreground hover:text-destructive',
                              )}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <section className="min-w-0 space-y-4">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="bg-card border-input flex flex-1 items-center gap-2 rounded-lg border px-3 py-2">
                <Search className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden="true" />
                <input
                  ref={inputRef}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search titles and messages across all accounts..."
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label="Clear query"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <Button
                variant={showAdvanced || hasAdvancedActive ? 'default' : 'outline'}
                size="sm"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                Filters
              </Button>
            </div>

            {showAdvanced && (
              <div className="border-border bg-card grid gap-3 rounded-lg border p-3 text-xs sm:grid-cols-2">
                <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={exact}
                      onChange={(e) => setExact(e.target.checked)}
                    />
                    Exact phrase
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={titlesOnly}
                      onChange={(e) => setTitlesOnly(e.target.checked)}
                    />
                    Titles only
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span>Role:</span>
                    <select
                      value={roleFilter}
                      disabled={titlesOnly}
                      onChange={(e) => setRoleFilter(e.target.value as 'all' | SearchRole)}
                      className="border-input bg-background rounded border px-2 py-1 text-xs"
                    >
                      <option value="all">All</option>
                      <option value="user">User only</option>
                      <option value="assistant">Assistant only</option>
                    </select>
                  </label>
                </div>
                <label className="space-y-1">
                  <span className="text-muted-foreground block">
                    Must include (comma separated)
                  </span>
                  <input
                    type="text"
                    value={includeRaw}
                    onChange={(e) => setIncludeRaw(e.target.value)}
                    placeholder="e.g. docker, postgres"
                    className="border-input bg-background w-full rounded border px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground block">Exclude (comma separated)</span>
                  <input
                    type="text"
                    value={excludeRaw}
                    onChange={(e) => setExcludeRaw(e.target.value)}
                    placeholder="e.g. draft, test"
                    className="border-input bg-background w-full rounded border px-2.5 py-1.5 text-xs"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="text-muted-foreground flex items-center justify-between text-xs">
            <span>
              {result.totalMatched} conversation{result.totalMatched === 1 ? '' : 's'}
              {result.totalMatched > result.hits.length ? ` (showing ${result.hits.length})` : ''}
            </span>
          </div>

          {result.hits.length === 0 ? (
            <div className="border-border bg-card text-muted-foreground rounded-lg border p-8 text-center text-sm">
              {stats.total === 0
                ? 'No conversations indexed yet. Open Gemini, ChatGPT, or Claude tabs to build your local index.'
                : 'No conversations match your current search and filters.'}
            </div>
          ) : (
            <ul className="space-y-3">
              {result.hits.map((hit) => {
                const acct = hit.account;
                const dotColor = acct?.containerColor
                  ? (CONTAINER_DOT_COLORS[acct.containerColor] ?? '#888')
                  : null;
                return (
                  <li
                    key={hit.key}
                    className="border-border bg-card hover:border-primary/50 rounded-lg border p-4 transition-colors"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span
                            className={cn(
                              'rounded border px-1.5 py-0.5 text-[11px] font-semibold',
                              PLATFORM_COLORS[hit.platform],
                            )}
                          >
                            {PLATFORM_LABELS[hit.platform]}
                          </span>
                          {acct && (
                            <span className="bg-secondary text-secondary-foreground inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-medium">
                              <span>{formatAccountPrimary(acct)}</span>
                              {acct.alias && acct.email && (
                                <span className="text-muted-foreground font-normal">
                                  ({acct.email})
                                </span>
                              )}
                            </span>
                          )}
                          {acct?.containerName && (
                            <span className="border-border inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]">
                              {dotColor && (
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: dotColor }}
                                />
                              )}
                              {acct.containerName}
                            </span>
                          )}
                          {hit.platform === 'gemini' && acct?.routeUserId && (
                            <span className="border-border text-muted-foreground rounded border px-1.5 py-0.5 text-[11px]">
                              /u/{acct.routeUserId}
                            </span>
                          )}
                          {hit.updateTime > 0 && (
                            <span className="text-muted-foreground ml-auto text-[11px]">
                              {formatDate(hit.updateTime)}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleOpenHit(hit)}
                          className="hover:text-primary block text-left text-base leading-snug font-semibold"
                        >
                          {renderHighlighted(
                            hit.title || 'Untitled conversation',
                            result.highlightTerms,
                          )}
                        </button>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleOpenHit(hit)}
                          title={
                            acct?.containerName
                              ? `Open in Firefox container "${acct.containerName}"`
                              : 'Open conversation'
                          }
                        >
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          {acct?.containerName ? `Open (${acct.containerName})` : 'Open'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleCopyUrl(hit)}
                          title="Copy conversation URL"
                        >
                          {copiedKey === hit.key ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </div>
                    </div>

                    {hit.snippets.length > 0 && (
                      <div className="mt-2.5 space-y-1.5">
                        {hit.snippets.map((snippet, idx) => (
                          <p
                            key={idx}
                            className="bg-muted/50 text-muted-foreground rounded px-2.5 py-1.5 text-xs leading-relaxed"
                          >
                            <span className="text-foreground mr-1.5 font-semibold uppercase">
                              {snippet.role === 'user'
                                ? 'You:'
                                : snippet.role === 'assistant'
                                  ? 'AI:'
                                  : 'Title:'}
                            </span>
                            {renderHighlighted(snippet.text, result.highlightTerms)}
                          </p>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
