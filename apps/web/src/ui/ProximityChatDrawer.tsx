/**
 * @fileoverview Backwards-compatible re-export delegating `ProximityChatDrawer`
 * to the upgraded F1.3 tabbed `ChatHub`.
 * @module @collab/web/ui/ProximityChatDrawer
 * @see F1.3 — Whole-map global chat, filters & tagging
 */

export { ChatHub as ProximityChatDrawer, filterChatMessages, renderSafeMessageBody } from './ChatHub';
