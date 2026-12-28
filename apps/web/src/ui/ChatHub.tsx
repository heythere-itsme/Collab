/**
 * @fileoverview Tabbed `ChatHub` upgrading `ProximityChatDrawer` with four
 * channels (`Global`, `Proximity`, `Private Room`, `Announcements`), `@username`
 * mention autocomplete, rate-limited `@here`/`@all` confirmation, quick and
 * inline `#hashtag` chips, multi-filter search bar, pinning, thread replies,
 * unread/mention badges, chime toggle, and XSS-safe React token rendering.
 * @module @collab/web/ui/ChatHub
 * @see Step 2.5 — Server-enforced proximity chat
 * @see Step 4.2 — WAI-ARIA 1.2 keyboard navigation & focus restoration
 * @see F1.3 — Whole-map global chat, filters & tagging
 */

import { QUICK_CHAT_TAGS, type ChatChannel, type ChatMessage } from '@collab/shared';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { socketClient } from '../network/SocketClient';
import { getMemberTags, useHasPermission } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel';

const TAG_COLORS: readonly string[] = [
  'bg-avatar-local/20 text-avatar-local border-avatar-local/40',
  'bg-zone-highlight/20 text-zone-highlight border-zone-highlight/40',
  'bg-avatar-remote/20 text-avatar-remote border-avatar-remote/40',
  'bg-ui-amber-bg text-ui-amber border-ui-amber/40',
];

function tagChipClass(tag: string): string {
  const hash = tag.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return TAG_COLORS[hash % TAG_COLORS.length] ?? TAG_COLORS[0]!;
}

const CHANNELS: readonly { readonly id: ChatChannel; readonly label: string }[] = [
  { id: 'global', label: 'Global' },
  { id: 'proximity', label: 'Proximity' },
  { id: 'private_room', label: 'Private' },
  { id: 'announcements', label: 'Notes' },
];

/** Pure message filter helper exported for Vitest unit verification. */
export interface ChatFilterCriteria {
  readonly channel: ChatChannel;
  readonly activeTags: readonly string[];
  readonly senderQuery: string;
  readonly keyword: string;
  readonly mentionsMeOnly: boolean;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly identity: string;
  readonly displayName: string;
  readonly unreadIds?: ReadonlySet<string> | undefined;
}

export function filterChatMessages(
  messages: readonly ChatMessage[],
  criteria: ChatFilterCriteria,
): ChatMessage[] {
  const senderLower = criteria.senderQuery.trim().toLowerCase();
  const keywordLower = criteria.keyword.trim().toLowerCase();
  const idLower = criteria.identity.toLowerCase();
  const nameLower = criteria.displayName.toLowerCase();

  return messages.filter((msg) => {
    const channel = msg.channel ?? 'proximity';
    if (channel !== criteria.channel) return false;
    if (criteria.pinnedOnly && !msg.pinned) return false;
    if (criteria.unreadOnly && criteria.unreadIds && !criteria.unreadIds.has(msg.id)) {
      return false;
    }
    if (criteria.mentionsMeOnly) {
      const mentioned =
        msg.mentionAll === true ||
        msg.mentions.some((m) => m.toLowerCase() === idLower || m.toLowerCase() === nameLower);
      if (!mentioned) return false;
    }
    if (criteria.activeTags.length > 0) {
      const hasAll = criteria.activeTags.every((t) => msg.tags.includes(t.toLowerCase()));
      if (!hasAll) return false;
    }
    if (
      senderLower &&
      !msg.senderName.toLowerCase().includes(senderLower) &&
      !msg.senderId.toLowerCase().includes(senderLower)
    ) {
      return false;
    }
    if (keywordLower && !msg.body.toLowerCase().includes(keywordLower)) {
      return false;
    }
    return true;
  });
}

/**
 * XSS-safe rich text renderer converting `@mentions`, `#tags`, and `http(s)://`
 * URLs strictly into plain React nodes (never `dangerouslySetInnerHTML`).
 */
export function renderSafeMessageBody(
  body: string,
  onTagClick?: (tag: string) => void,
): ReactNode[] {
  const pattern = /(https?:\/\/[^\s]+|@[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}|#[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})/g;
  const parts = body.split(pattern);
  return parts.map((part, idx) => {
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-avatar-local/70 hover:text-avatar-local"
        >
          {part}
        </a>
      );
    }
    if (part.startsWith('@') && part.length > 1) {
      return (
        <span
          key={idx}
          className="rounded bg-avatar-local/20 px-1 font-semibold text-avatar-local"
        >
          {part}
        </span>
      );
    }
    if (part.startsWith('#') && part.length > 1) {
      const tag = part.slice(1).toLowerCase();
      return (
        <button
          key={idx}
          type="button"
          onClick={() => onTagClick?.(tag)}
          className="rounded bg-zone-highlight/15 px-1 font-medium text-zone-highlight hover:bg-zone-highlight/25"
        >
          {part}
        </button>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function ChatHub(): ReactElement {
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const localZoneLabel = useRoomStore((s) => s.localZoneLabel);
  const messages = useRoomStore((s) => s.chatMessages);
  const chatError = useRoomStore((s) => s.chatError);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const peerZones = useRoomStore((s) => s.peerZones);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);
  const setContextMenuTarget = useRoomStore((s) => s.setContextMenuTarget);
  const setReportModalTarget = useRoomStore((s) => s.setReportModalTarget);
  const canModerateChat = useHasPermission('moderate_chat');
  const channel = useRoomStore((s) => s.chatChannel);
  const open = useRoomStore((s) => s.chatDrawerOpen);
  const unreadCounts = useRoomStore((s) => s.unreadCounts);
  const mentionCounts = useRoomStore((s) => s.mentionCounts);
  const unreadMessageIds = useRoomStore((s) => s.unreadMessageIds);
  const mentionChimeEnabled = useRoomStore((s) => s.mentionChimeEnabled);
  const setChannel = useRoomStore((s) => s.setChatChannel);
  const setOpen = useRoomStore((s) => s.setChatDrawerOpen);
  const setChatError = useRoomStore((s) => s.setChatError);
  const toggleMentionChime = useRoomStore((s) => s.toggleMentionChime);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [filterTags, setFilterTags] = useState<string[]>([]);
  const [senderFilter, setSenderFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [mentionsMeOnly, setMentionsMeOnly] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [confirmBroadcast, setConfirmBroadcast] = useState(false);

  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const isConnected = connectionStatus === 'connected' || connectionStatus === 'reconnecting';
  const totalUnread =
    unreadCounts.global +
    unreadCounts.proximity +
    unreadCounts.private_room +
    unreadCounts.announcements;
  const totalMentions =
    mentionCounts.global +
    mentionCounts.proximity +
    mentionCounts.private_room +
    mentionCounts.announcements;

  // Detect active `@query` token at the end of the draft for autocomplete.
  const mentionMatch = draft.match(/(?:^|\s)@([a-zA-Z0-9._-]*)$/);
  const mentionQuery = mentionMatch ? (mentionMatch[1] ?? '').toLowerCase() : null;
  const mentionOptions = useMemo(() => {
    if (mentionQuery === null) return [];
    const peers = Object.values(remotePeers).map((p) => ({
      id: p.userId,
      label: p.displayName,
      zone: peerZones[p.userId] ?? 'Open',
    }));
    const broadcast =
      channel === 'global' || channel === 'announcements'
        ? [
            { id: 'here', label: 'here', zone: 'Broadcast' },
            { id: 'all', label: 'all', zone: 'Broadcast' },
          ]
        : [];
    return [...broadcast, ...peers]
      .filter(
        (opt) =>
          opt.label.toLowerCase().includes(mentionQuery) ||
          opt.id.toLowerCase().includes(mentionQuery),
      )
      .slice(0, 6);
  }, [channel, mentionQuery, peerZones, remotePeers]);

  const unreadIds = useMemo(() => new Set(Object.keys(unreadMessageIds)), [unreadMessageIds]);

  const filteredMessages = useMemo(
    () =>
      filterChatMessages(messages, {
        channel,
        activeTags: filterTags,
        senderQuery: senderFilter,
        keyword,
        mentionsMeOnly,
        pinnedOnly,
        unreadOnly,
        identity,
        displayName,
        unreadIds,
      }),
    [channel, displayName, filterTags, identity, keyword, mentionsMeOnly, messages, pinnedOnly, senderFilter, unreadIds, unreadOnly],
  );

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [filteredMessages.length, open]);

  const closeDrawer = (): void => {
    setOpen(false);
    window.requestAnimationFrame(() => launcherRef.current?.focus());
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDrawer();
    }
  };

  const insertMention = (handle: string): void => {
    const clean = handle.replace(/\s+/g, '');
    setDraft((prev) => prev.replace(/(^|\s)@[a-zA-Z0-9._-]*$/, `$1@${clean} `));
    inputRef.current?.focus();
  };

  const toggleDraftTag = (tag: string): void => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  const toggleFilterTag = (tag: string): void => {
    setFilterTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !isConnected || sending) return;

    const hasBroadcast = /(?:^|\s)@(?:here|all)\b/i.test(trimmed);
    if (hasBroadcast && !confirmBroadcast) {
      setConfirmBroadcast(true);
      setChatError('Click Send again to confirm @here/@all notification.');
      return;
    }

    setSending(true);
    setChatError(null);
    const result = await socketClient.sendChatMessage(trimmed, {
      channel,
      tags: selectedTags,
      ...(replyTo ? { replyToId: replyTo.id } : {}),
      ...(hasBroadcast ? { allowMentionAll: confirmBroadcast } : {}),
    });
    setSending(false);
    setConfirmBroadcast(false);

    if (!result.ok) {
      setChatError(result.error ?? 'Failed to send message.');
      return;
    }

    setDraft('');
    setSelectedTags([]);
    setReplyTo(null);
  };

  if (!open) {
    return (
      <button
        ref={launcherRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded="false"
        aria-controls="chat-hub-drawer"
        aria-label={`Open chat hub (${totalUnread} unread, ${totalMentions} mentions)`}
        data-ui-overlay="true"
        className={`pixel-panel pixel-btn fixed bottom-3 left-3 z-20 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-ui-text ${FOCUS_RING}`}
      >
        <span className="font-pixel">Chat</span>
        {totalMentions > 0 && (
          <span className="font-pixel rounded-sm bg-ui-amber px-1.5 py-0.5 text-[10px] font-bold text-ui-panel">
            @{totalMentions}
          </span>
        )}
        {totalUnread > 0 && (
          <span className="font-pixel rounded-sm bg-avatar-local/20 px-1.5 py-0.5 text-[10px] font-bold text-avatar-local">
            {totalUnread}
          </span>
        )}
      </button>
    );
  }

  return (
    <aside
      id="chat-hub-drawer"
      role="dialog"
      aria-modal="false"
      aria-label="Chat hub"
      data-ui-overlay="true"
      onKeyDown={handleKeyDown}
      className="pixel-panel fixed bottom-3 left-3 z-20 flex h-[28rem] w-96 flex-col overflow-hidden rounded-xl text-ui-text"
    >
      <header className="flex items-center justify-between border-b-2 border-ui-border bg-ui-panel px-3 py-2 text-xs">
        <div className="min-w-0">
          <p className="font-pixel text-[11px] font-bold text-ui-text">Chat Hub</p>
          <p className="truncate text-[10px] text-zone-highlight">
            {channel === 'private_room'
              ? localZoneLabel ?? 'Enter a private room'
              : channel === 'global'
                ? 'Whole map'
                : channel === 'announcements'
                  ? 'Pinned & important notes'
                  : 'Within hearing radius'}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleMentionChime}
            aria-pressed={mentionChimeEnabled}
            aria-label="Toggle mention chime"
            className={`rounded border border-wall-fill px-1.5 py-0.5 text-[10px] ${FOCUS_RING} ${
              mentionChimeEnabled ? 'text-zone-highlight' : 'text-slate-500'
            }`}
          >
            {mentionChimeEnabled ? 'Chime On' : 'Chime Off'}
          </button>
          <button
            type="button"
            onClick={() => setShowFilters((p) => !p)}
            aria-expanded={showFilters}
            className={`rounded border border-wall-fill px-1.5 py-0.5 text-[10px] text-slate-200 hover:bg-wall-fill/50 ${FOCUS_RING}`}
          >
            Filter
          </button>
          <button
            type="button"
            onClick={closeDrawer}
            aria-label="Close chat hub"
            className={`rounded border border-wall-fill px-2 py-0.5 text-[11px] text-slate-300 hover:bg-wall-fill/50 ${FOCUS_RING}`}
          >
            Close
          </button>
        </div>
      </header>

      <nav
        role="tablist"
        aria-label="Chat channels"
        className="flex gap-1 border-b-2 border-ui-border bg-ui-panel px-2 py-1.5 text-[11px]"
      >
        {CHANNELS.map((tab) => {
          const active = tab.id === channel;
          const unread = unreadCounts[tab.id];
          const mentions = mentionCounts[tab.id];
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setChannel(tab.id);
                socketClient.fetchChatHistory(tab.id);
              }}
              className={`flex-1 rounded-md border px-1.5 py-1 font-semibold transition ${FOCUS_RING} ${
                active
                  ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                  : 'border-transparent bg-ui-surface text-ui-text-muted hover:text-ui-text'
              }`}
            >
              {tab.label}
              {mentions > 0 ? ` (@${mentions})` : unread > 0 ? ` (${unread})` : ''}
            </button>
          );
        })}
      </nav>

      {showFilters && (
        <div className="space-y-1.5 border-b border-wall-fill/70 bg-slate-950/60 p-2 text-[10px]">
          <div className="flex gap-1.5">
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="Search text..."
              aria-label="Filter messages by keyword"
              className="min-w-0 flex-1 rounded border border-wall-fill bg-canvas-bg px-2 py-1 text-[11px]"
            />
            <input
              type="text"
              value={senderFilter}
              onChange={(e) => setSenderFilter(e.target.value)}
              placeholder="@sender"
              aria-label="Filter messages by sender"
              className="w-24 rounded border border-wall-fill bg-canvas-bg px-2 py-1 text-[11px]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {QUICK_CHAT_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => toggleFilterTag(tag)}
                aria-pressed={filterTags.includes(tag)}
                className={`rounded-full px-1.5 py-0.5 ${
                  filterTags.includes(tag)
                    ? 'bg-zone-highlight text-canvas-bg font-semibold'
                    : 'bg-wall-fill/60 text-slate-300'
                }`}
              >
                #{tag}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={mentionsMeOnly}
                onChange={(e) => setMentionsMeOnly(e.target.checked)}
              />
              Mentions me
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={pinnedOnly}
                onChange={(e) => setPinnedOnly(e.target.checked)}
              />
              Pinned
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={unreadOnly}
                onChange={(e) => setUnreadOnly(e.target.checked)}
              />
              Unread
            </label>
          </div>
        </div>
      )}

      <div
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Chat messages"
        className="flex-1 space-y-2 overflow-y-auto px-3 py-2 text-xs"
      >
        {filteredMessages.length === 0 ? (
          <p className="text-slate-400">
            {channel === 'private_room' && !localZoneName
              ? 'Step inside an authorized private vault to chat here.'
              : 'No matching messages yet.'}
          </p>
        ) : (
          filteredMessages.map((msg) => {
            const isSelf = msg.senderId === identity;
            const mentionedMe =
              !isSelf &&
              (msg.mentionAll === true ||
                msg.mentions.some(
                  (m) =>
                    m.toLowerCase() === identity.toLowerCase() ||
                    m.toLowerCase() === displayName.toLowerCase(),
                ));
            return (
              <div
                key={msg.id}
                className={`rounded-lg border px-2.5 py-1.5 ${
                  mentionedMe
                    ? 'border-ui-amber bg-ui-amber-bg'
                    : isSelf
                      ? 'ml-6 border-avatar-local/40 bg-avatar-local/15 text-ui-text'
                      : 'mr-6 border-ui-border bg-ui-surface-alt text-ui-text'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px]">
                  <span className="flex items-center gap-1 font-semibold text-ui-text">
                    {msg.pinned ? '📌 ' : ''}
                    {isSelf ? (
                      'You'
                    ) : (
                      <button
                        type="button"
                        onClick={(ev) =>
                          setContextMenuTarget({
                            userId: msg.senderId,
                            displayName: msg.senderName,
                            x: ev.clientX,
                            y: ev.clientY,
                          })
                        }
                        className="hover:underline"
                      >
                        {msg.senderName}
                      </button>
                    )}
                    {(() => {
                      const tags = getMemberTags(accessSnapshot, msg.senderId);
                      return (
                        <>
                          {tags.roleBadge && (
                            <span
                              className="font-pixel rounded px-1 text-[8px] font-bold text-ui-panel"
                              style={{ backgroundColor: tags.roleColorHex }}
                            >
                              {tags.roleBadge.name}
                            </span>
                          )}
                          {tags.customTags.map((t) => (
                            <span
                              key={t}
                              className="font-pixel rounded border border-avatar-remote/60 bg-avatar-remote/15 px-1 text-[8px] text-avatar-remote"
                            >
                              {t}
                            </span>
                          ))}
                          {tags.statusTag && (
                            <span className="font-pixel rounded bg-ui-surface px-1 text-[8px] text-ui-text-muted">
                              {tags.statusTag}
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </span>
                  <div className="flex items-center gap-1.5 text-ui-text-muted">
                    <button
                      type="button"
                      onClick={() => setReplyTo(msg)}
                      className="hover:text-avatar-local"
                    >
                      Reply
                    </button>
                    {!isSelf && !msg.deletedByMod && (
                      <button
                        type="button"
                        onClick={() =>
                          setReportModalTarget({
                            targetType: 'chat_message',
                            targetId: msg.id,
                            label: `${msg.senderName}: ${msg.body.slice(0, 32)}`,
                          })
                        }
                        className="hover:text-ui-amber"
                      >
                        Report
                      </button>
                    )}
                    {canModerateChat && !msg.deletedByMod && (
                      <button
                        type="button"
                        onClick={() => void socketClient.deleteChatMessage(channel, msg.id)}
                        className="hover:text-ui-danger-soft"
                      >
                        Del
                      </button>
                    )}
                    {(channel === 'global' || channel === 'announcements') && isSelf && (
                      <button
                        type="button"
                        onClick={() =>
                          void socketClient.togglePinMessage(channel, msg.id, !msg.pinned)
                        }
                        className="hover:text-zone-highlight"
                      >
                        {msg.pinned ? 'Unpin' : 'Pin'}
                      </button>
                    )}
                    <span>
                      {new Date(msg.sentAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                </div>
                {msg.replyPreview && (
                  <p className="mb-1 border-l-2 border-avatar-local/60 pl-2 text-[10px] text-slate-400">
                    {msg.replyPreview}
                  </p>
                )}
                <p className="break-words">
                  {renderSafeMessageBody(msg.body, toggleFilterTag)}
                </p>
                {msg.tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {msg.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleFilterTag(tag)}
                        className={`rounded border px-1.5 py-0.25 text-[9px] font-semibold ${tagChipClass(tag)}`}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={scrollEndRef} />
      </div>

      {mentionOptions.length > 0 && (
        <div className="border-t border-wall-fill/70 bg-slate-950/95 px-2 py-1 text-[11px]">
          {mentionOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => insertMention(opt.label)}
              className="flex w-full items-center justify-between rounded px-2 py-1 hover:bg-wall-fill/50"
            >
              <span className="font-semibold text-avatar-local">@{opt.label}</span>
              <span className="text-[10px] text-slate-400">{opt.zone}</span>
            </button>
          ))}
        </div>
      )}

      {replyTo && (
        <div className="flex items-center justify-between border-t border-wall-fill/70 bg-slate-900/80 px-3 py-1 text-[10px] text-slate-300">
          <span className="truncate">Replying to {replyTo.senderName}</span>
          <button type="button" onClick={() => setReplyTo(null)} className="text-slate-400 hover:text-white">
            Cancel
          </button>
        </div>
      )}

      {chatError && (
        <p role="alert" className="border-t border-red-900/60 bg-red-950/70 px-3 py-1 text-[11px] text-red-200">
          {chatError}
        </p>
      )}

      <div className="flex flex-wrap gap-1 border-t border-wall-fill/60 px-2 pt-1.5 text-[10px]">
        {QUICK_CHAT_TAGS.map((tag) => (
          <button
            key={tag}
            type="button"
            onClick={() => toggleDraftTag(tag)}
            aria-pressed={selectedTags.includes(tag)}
            className={`rounded-full px-1.5 py-0.5 ${
              selectedTags.includes(tag)
                ? 'bg-avatar-local text-canvas-bg font-semibold'
                : 'bg-wall-fill/50 text-slate-300 hover:bg-wall-fill'
            }`}
          >
            #{tag}
          </button>
        ))}
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-1.5 p-2">
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setConfirmBroadcast(false);
          }}
          disabled={!isConnected || sending}
          placeholder={`Message #${channel} (@mention, #tag)...`}
          aria-label="Chat message"
          maxLength={500}
          className="min-w-0 flex-1 rounded border border-wall-fill bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-avatar-local focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!isConnected || sending || draft.trim().length === 0}
          className={`rounded bg-avatar-local px-3 py-1.5 text-xs font-semibold text-canvas-bg hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING}`}
        >
          Send
        </button>
      </form>
    </aside>
  );
}
