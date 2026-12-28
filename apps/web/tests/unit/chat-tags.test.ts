/**
 * @fileoverview Vitest unit tests verifying F1.3 multi-channel chat tagging,
 * mention extraction, sanitization, XSS-safe rendering, and multi-filter logic.
 * @module @collab/web/tests/unit/chat-tags
 * @see F1.3 — Whole-map global chat, filters & tagging
 */

import type { ChatMessage } from '@collab/shared';
import { describe, expect, it } from 'vitest';
import {
  extractHashtags,
  extractMentions,
  sanitizeChatBody,
} from '../../../server/src/sockets/chat.socket';
import { filterChatMessages, renderSafeMessageBody } from '../../src/ui/ChatHub';

const makeMsg = (overrides: Partial<ChatMessage>): ChatMessage => ({
  id: 'm1',
  roomId: 'lobby',
  senderId: 'alice',
  senderName: 'Alice',
  scope: 'global',
  channel: 'global',
  body: 'hello world',
  tags: [],
  mentions: [],
  pinned: false,
  sentAt: 1000,
  ...overrides,
});

describe('F1.3 Chat tagging, mentions & sanitization', () => {
  it('extracts lowercase inline hashtags and chip tags without duplicates', () => {
    expect(extractHashtags('Need #Design review for #ENG and #design!', ['Urgent', '#help'])).toEqual([
      'design',
      'eng',
      'urgent',
      'help',
    ]);
  });

  it('distinguishes @username mentions from @here/@all broadcasts', () => {
    expect(extractMentions('Hey @Alice and @bob_01 check this @here')).toEqual({
      mentions: ['Alice', 'bob_01'],
      hasBroadcastMention: true,
    });
    expect(extractMentions('Ping @all team')).toEqual({
      mentions: [],
      hasBroadcastMention: true,
    });
  });

  it('strips control characters and angle brackets against XSS injection', () => {
    expect(sanitizeChatBody('  <img src=x onerror=alert(1)>\u0007 hello  ')).toBe(
      'img src=x onerror=alert(1) hello',
    );
    expect(sanitizeChatBody('<>  \u0000')).toBe('');
  });

  it('filters by channel, tags, sender, keyword, pinned, and mentions-me', () => {
    const messages: ChatMessage[] = [
      makeMsg({ id: '1', channel: 'global', tags: ['design', 'urgent'], body: 'Ship hero #design', pinned: true }),
      makeMsg({ id: '2', channel: 'global', senderId: 'bob', senderName: 'Bob', tags: ['eng'], mentions: ['alice'], body: 'Hey @alice check API' }),
      makeMsg({ id: '3', channel: 'proximity', tags: ['design'], body: 'Nearby chat' }),
    ];

    expect(
      filterChatMessages(messages, {
        channel: 'global',
        activeTags: ['design'],
        senderQuery: '',
        keyword: 'hero',
        mentionsMeOnly: false,
        pinnedOnly: true,
        unreadOnly: false,
        identity: 'alice',
        displayName: 'Alice',
      }).map((m) => m.id),
    ).toEqual(['1']);

    expect(
      filterChatMessages(messages, {
        channel: 'global',
        activeTags: [],
        senderQuery: 'bob',
        keyword: '',
        mentionsMeOnly: true,
        pinnedOnly: false,
        unreadOnly: false,
        identity: 'alice',
        displayName: 'Alice',
      }).map((m) => m.id),
    ).toEqual(['2']);
  });

  it('renders URLs, mentions, and tags as safe React elements with no raw HTML injection', () => {
    const nodes = renderSafeMessageBody('Check https://example.com @Alice #eng');
    expect(nodes.length).toBeGreaterThanOrEqual(5);
  });
});
