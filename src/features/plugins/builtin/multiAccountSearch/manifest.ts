import type { PluginManifest } from '../../types';
import { MULTI_ACCOUNT_SEARCH_PLUGIN_ID } from './types';

export const MULTI_ACCOUNT_SEARCH_MANIFEST: PluginManifest = {
  id: MULTI_ACCOUNT_SEARCH_PLUGIN_ID,
  name: 'Multi-Account Search',
  description:
    'Index conversations locally in IndexedDB across Gemini, ChatGPT, and Claude accounts for instant full-text search with account labels and Firefox Container links.',
  version: '1.0.0',
  i18n: {
    zh: {
      name: '多账号全局搜索',
      description:
        '在本地 IndexedDB 中索引 Gemini、ChatGPT 和 Claude 多个账号的完整对话，支持快速全文搜索、账号别名与 Firefox 容器直达。',
    },
    zh_TW: {
      name: '多帳號全域搜尋',
      description:
        '在本機 IndexedDB 中索引 Gemini、ChatGPT 與 Claude 多個帳號的完整對話，支援快速全文搜尋、帳號別名與 Firefox 容器直達。',
    },
    ja: {
      name: 'マルチアカウント横断検索',
      description:
        'Gemini、ChatGPT、Claude の複数アカウントの会話をローカル IndexedDB に保存し、アカウント識別付きで高速全文検索できます。',
    },
    ko: {
      name: '멀티 계정 통합 검색',
      description:
        'Gemini, ChatGPT, Claude의 여러 계정 대화를 로컬 IndexedDB에 인덱싱하여 계정 표시와 함께 빠르게 전체 검색합니다.',
    },
    fr: {
      name: 'Recherche multi-comptes',
      description:
        'Indexe localement vos conversations Gemini, ChatGPT et Claude dans IndexedDB pour une recherche plein texte rapide par compte et conteneur Firefox.',
    },
    es: {
      name: 'Búsqueda multicuenta',
      description:
        'Indexa localmente tus conversaciones de Gemini, ChatGPT y Claude en IndexedDB para buscar texto completo por cuenta y contenedor de Firefox.',
    },
    pt: {
      name: 'Busca multiconta',
      description:
        'Indexa localmente conversas do Gemini, ChatGPT e Claude no IndexedDB para busca rápida em texto completo por conta e contêiner do Firefox.',
    },
    ru: {
      name: 'Мультиаккаунтный поиск',
      description:
        'Локально индексирует чаты Gemini, ChatGPT и Claude в IndexedDB для быстрого полнотекстового поиска по аккаунтам и контейнерам Firefox.',
    },
    ar: {
      name: 'بحث متعدد الحسابات',
      description:
        'يفهرس محادثات Gemini وChatGPT وClaude محليًا في IndexedDB للبحث النصي السريع مع تحديد الحساب وحاوية Firefox.',
    },
  },
  author: 'voyager-official',
  category: 'productivity',
  license: 'GPL-3.0-or-later',
  engine: '>=1.6.0',
  tier: 'declarative',
  matches: [
    'https://gemini.google.com/*',
    'https://chatgpt.com/*',
    'https://chat.openai.com/*',
    'https://claude.ai/*',
  ],
  requires: { formFactors: ['desktop', 'mobile'] },
  contributes: {},
};
