/**
 * @fileoverview Collapsible WAI-ARIA 1.2 proximity chat drawer bound to the
 * server-enforced Socket.IO `chat:send` / `chat:message` channel with
 * Esc-to-close, focus restoration, live message announcements, and keyboard
 * isolation from the PixiJS canvas.
 * @module @collab/web/ui/ProximityChatDrawer
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 */

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { socketClient } from '../network/SocketClient';
import { useRoomStore } from '../store/useRoomStore';

const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:ring-offset-1 focus-visible:ring-offset-canvas-bg';

/**
 * Floating bottom-left proximity chat drawer scoped strictly by the server to
 * same-zone and in-range room participants.
 */
export function ProximityChatDrawer(): ReactElement {
  const connectionStatus = useRoomStore((s) => s.connectionStatus);
  const localZoneLabel = useRoomStore((s) => s.localZoneLabel);
  const messages = useRoomStore((s) => s.chatMessages);
  const chatError = useRoomStore((s) => s.chatError);
  const identity = useRoomStore((s) => s.identity);
  const setChatError = useRoomStore((s) => s.setChatError);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const isConnected = connectionStatus === 'connected' || connectionStatus === 'reconnecting';
  const scopeLabel = localZoneLabel ?? `Open Floor · ${PHYSICS_CONFIG.maxDistance}px`;

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, open]);

  const closeDrawer = (): void => {
    setOpen(false);
    // Step 4.2 [Focus restoration invariant]: return keyboard focus to the
    // launcher button when closing the drawer via button or Escape key.
    window.requestAnimationFrame(() => {
      launcherRef.current?.focus();
    });
  };

  const handleDrawerKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDrawer();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !isConnected || sending) {
      return;
    }

    setSending(true);
    setChatError(null);
    const result = await socketClient.sendChatMessage(trimmed);
    setSending(false);

    if (!result.ok) {
      setChatError(result.error ?? 'Failed to send message.');
      return;
    }

    setDraft('');
  };

  if (!open) {
    return (
      <button
        ref={launcherRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded="false"
        aria-controls="proximity-chat-drawer"
        aria-label={`Open proximity chat (${messages.length} messages)`}
        data-ui-overlay="true"
        className={`fixed bottom-3 left-3 z-20 flex items-center gap-2 rounded-lg border border-wall-fill bg-canvas-bg/90 px-3 py-2 text-xs font-medium text-slate-100 shadow-lg hover:bg-wall-fill/60 ${FOCUS_RING}`}
      >
        <span>Chat</span>
        {messages.length > 0 && (
          <span className="rounded-full bg-avatar-local/20 px-1.5 py-0.5 text-[10px] font-semibold text-avatar-local">
            {messages.length}
          </span>
        )}
      </button>
    );
  }

  return (
    <aside
      id="proximity-chat-drawer"
      role="dialog"
      aria-modal="false"
      aria-label="Proximity chat"
      data-ui-overlay="true"
      onKeyDown={handleDrawerKeyDown}
      className="fixed bottom-3 left-3 z-20 flex h-80 w-80 flex-col overflow-hidden rounded-lg border border-wall-fill bg-canvas-bg/95 text-slate-100 shadow-2xl backdrop-blur"
    >
      <header className="flex items-center justify-between border-b border-wall-fill/80 px-3 py-2 text-xs">
        <div className="min-w-0">
          <p className="font-semibold text-slate-100">Proximity Chat</p>
          <p className="truncate text-[10px] text-zone-highlight">{scopeLabel}</p>
        </div>
        <button
          type="button"
          onClick={closeDrawer}
          aria-label="Close proximity chat"
          className={`rounded border border-wall-fill px-2 py-0.5 text-[11px] text-slate-300 hover:bg-wall-fill/50 ${FOCUS_RING}`}
        >
          Close
        </button>
      </header>

      <div
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Chat messages"
        className="flex-1 space-y-2 overflow-y-auto px-3 py-2 text-xs"
      >
        {messages.length === 0 ? (
          <p className="text-slate-400">
            {isConnected
              ? 'Messages are delivered strictly to peers in your zone and range.'
              : 'Join a room to chat with nearby peers.'}
          </p>
        ) : (
          messages.map((msg) => {
            const isSelf = msg.senderId === identity;
            return (
              <div
                key={msg.id}
                className={`rounded-md px-2.5 py-1.5 ${
                  isSelf ? 'ml-6 bg-avatar-local/20 text-sky-50' : 'mr-6 bg-slate-800 text-slate-100'
                }`}
              >
                <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px]">
                  <span className="font-semibold text-slate-300">
                    {isSelf ? 'You' : msg.senderName}
                  </span>
                  <span className="text-slate-500">
                    {new Date(msg.sentAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p className="break-words">{msg.body}</p>
              </div>
            );
          })
        )}
        <div ref={scrollEndRef} />
      </div>

      {chatError && (
        <p role="alert" className="border-t border-red-900/60 bg-red-950/70 px-3 py-1 text-[11px] text-red-200">
          {chatError}
        </p>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="flex gap-1.5 border-t border-wall-fill/80 p-2">
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={!isConnected || sending}
          placeholder={isConnected ? 'Say something nearby...' : 'Join a room first'}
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
