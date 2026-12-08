import { describe, expect, it } from 'vitest';

import { validateManifest } from '../../../manifest/validate';
import { matchRecord } from '../db';
import { MULTI_ACCOUNT_SEARCH_MANIFEST } from '../manifest';
import { extractChatGptMessages, extractClaudeMessages, extractGeminiMessages } from '../syncers';
import { buildAccountKey, buildRecordKey, type SearchConversationRecord } from '../types';

const SAMPLE_RECORD: SearchConversationRecord = {
  key: 'chatgpt:chatgpt|em:work@example.com:conv-1',
  platform: 'chatgpt',
  accountKey: 'chatgpt|em:work@example.com',
  id: 'conv-1',
  title: 'Kubernetes Postgres Setup',
  url: 'https://chatgpt.com/c/conv-1',
  updateTime: 1700000000000,
  messages: [
    { id: 'm1', role: 'user', text: 'How do I deploy postgres with docker compose?' },
    { id: 'm2', role: 'assistant', text: 'Use a persistent volume and healthcheck for postgres.' },
  ],
};

describe('multiAccountSearch', () => {
  it('validates the official builtin manifest', () => {
    expect(validateManifest(MULTI_ACCOUNT_SEARCH_MANIFEST).success).toBe(true);
    expect(MULTI_ACCOUNT_SEARCH_MANIFEST.matches).toEqual([
      'https://gemini.google.com/*',
      'https://chatgpt.com/*',
      'https://chat.openai.com/*',
      'https://claude.ai/*',
    ]);
  });

  it('builds distinct account and record keys for multi-account and Firefox containers', () => {
    const k1 = buildAccountKey('chatgpt', { email: 'A@Example.com' });
    const k2 = buildAccountKey('chatgpt', {
      email: 'a@example.com',
      containerId: 'firefox-container-3',
    });
    const k3 = buildAccountKey('gemini', { email: 'user@gmail.com', routeUserId: '1' });

    expect(k1).toBe('chatgpt|em:a@example.com');
    expect(k2).toBe('chatgpt|ct:firefox-container-3|em:a@example.com');
    expect(k3).toBe('gemini|em:user@gmail.com');
    expect(buildRecordKey('chatgpt', k1, '123')).not.toBe(buildRecordKey('chatgpt', k2, '123'));
  });

  it('supports full-text, exact phrase, titlesOnly, roleFilter, include and exclude filters', () => {
    expect(
      matchRecord(SAMPLE_RECORD, {
        requiredTerms: ['docker', 'volume'],
        excludeTerms: [],
        titlesOnly: false,
        roleFilter: 'all',
      }),
    ).toMatchObject({ matchCount: 2, titleMatched: false });

    expect(
      matchRecord(SAMPLE_RECORD, {
        requiredTerms: ['docker compose'],
        excludeTerms: [],
        titlesOnly: false,
        roleFilter: 'user',
      }),
    ).toMatchObject({ matchCount: 1 });

    expect(
      matchRecord(SAMPLE_RECORD, {
        requiredTerms: ['docker compose'],
        excludeTerms: [],
        titlesOnly: false,
        roleFilter: 'assistant',
      }),
    ).toBeNull();

    expect(
      matchRecord(SAMPLE_RECORD, {
        requiredTerms: ['kubernetes'],
        excludeTerms: [],
        titlesOnly: true,
        roleFilter: 'all',
      }),
    ).toMatchObject({ titleMatched: true });

    expect(
      matchRecord(SAMPLE_RECORD, {
        requiredTerms: ['docker'],
        excludeTerms: [],
        titlesOnly: true,
        roleFilter: 'all',
      }),
    ).toBeNull();

    expect(
      matchRecord(SAMPLE_RECORD, {
        requiredTerms: ['postgres'],
        excludeTerms: ['volume'],
        titlesOnly: false,
        roleFilter: 'all',
      }),
    ).toBeNull();
  });

  it('extracts messages cleanly for ChatGPT, Claude, and Gemini payloads', () => {
    const chatgptMsgs = extractChatGptMessages(
      {
        root: { parent: null, message: null },
        n1: {
          parent: 'root',
          message: { id: 'u1', author: { role: 'user' }, content: { parts: ['Hello'] } },
        },
        n2: {
          parent: 'n1',
          message: { id: 'a1', author: { role: 'assistant' }, content: { parts: ['Hi there'] } },
        },
      },
      'n2',
    );
    expect(chatgptMsgs).toEqual([
      { id: 'u1', role: 'user', text: 'Hello', time: undefined },
      { id: 'a1', role: 'assistant', text: 'Hi there', time: undefined },
    ]);

    const claudeMsgs = extractClaudeMessages([
      { uuid: 'c1', sender: 'human', text: 'Question' },
      { uuid: 'c2', sender: 'assistant', content: [{ type: 'text', text: 'Answer' }] },
    ]);
    expect(claudeMsgs).toEqual([
      { id: 'c1', role: 'user', text: 'Question', time: undefined },
      { id: 'c2', role: 'assistant', text: 'Answer', time: undefined },
    ]);

    const geminiMsgs = extractGeminiMessages([
      [[['c_1', 'r_1'], null, [['Prompt']], [[['rc_1', ['Reply']]]]]],
    ]);
    expect(geminiMsgs).toEqual([
      { id: 'r_1_user', role: 'user', text: 'Prompt' },
      { id: 'r_1_model', role: 'assistant', text: 'Reply' },
    ]);
  });
});
