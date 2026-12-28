/**
 * @fileoverview Retro-modern reaction bar and floating emoji burst overlay built
 * with `motion/react`, triggering the local blocky avatar's wave animation while
 * honoring `prefers-reduced-motion`.
 * @module @collab/web/ui/EmojiBurst
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see D2.3 — Wave gesture triggered on greeting/emoji
 * @see D2.5 — Cohesive chunky-slate styling & reduced-motion support
 */

import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { ReactElement } from 'react';
import { useRoomStore } from '../store/useRoomStore';

const REACTIONS = ['👋', '👍', '🎉', '❤️', '🔥'] as const;

export function EmojiBurst(): ReactElement {
  const emojiBursts = useRoomStore((s) => s.emojiBursts);
  const triggerEmojiBurst = useRoomStore((s) => s.triggerEmojiBurst);
  const removeEmojiBurst = useRoomStore((s) => s.removeEmojiBurst);
  const triggerWave = useRoomStore((s) => s.triggerWave);
  const reducedMotion = useReducedMotion();

  return (
    <>
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-20 overflow-hidden">
        <AnimatePresence>
          {emojiBursts.map((item) => (
            <motion.span
              key={item.id}
              initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 0, scale: 0.7 }}
              animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: -220, scale: 1.25 }}
              exit={{ opacity: 0 }}
              transition={reducedMotion ? { duration: 0.2 } : { duration: 1.15, ease: 'easeOut' }}
              onAnimationComplete={() => removeEmojiBurst(item.id)}
              style={{ left: `${item.xOffsetPct}%`, bottom: '4.5rem' }}
              className="absolute text-3xl select-none"
            >
              {item.emoji}
            </motion.span>
          ))}
        </AnimatePresence>
      </div>

      <div
        role="toolbar"
        aria-label="Emoji reactions"
        data-ui-overlay="true"
        className="pixel-panel fixed bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full px-2 py-1"
      >
        {REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => {
              triggerEmojiBurst(emoji);
              triggerWave();
            }}
            aria-label={`React with ${emoji}`}
            className="rounded-full px-2 py-1 text-base transition hover:scale-110 hover:bg-ui-surface-alt active:scale-95 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none motion-reduce:transition-none"
          >
            {emoji}
          </button>
        ))}
      </div>
    </>
  );
}
