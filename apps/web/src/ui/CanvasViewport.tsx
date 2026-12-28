/**
 * @fileoverview React 19 viewport component that hosts the PixiJS v8 stage with
 * StrictMode-safe async initialization and WebGL context cleanup.
 * @module @collab/web/ui/CanvasViewport
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 */

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { PHYSICS_CONFIG } from '../config/physics.config';
import { StageManager } from '../engine/canvas/StageManager';

interface AvatarReadout {
  readonly x: number;
  readonly y: number;
}

/**
 * Full-viewport PixiJS v8 canvas host with a lightweight coordinate HUD.
 */
export function CanvasViewport(): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<AvatarReadout>({ x: 0, y: 0 });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    // WHY: Guard async `app.init()` with a local abort flag so React 19
    // StrictMode's simulated unmount/remount never mounts a duplicate canvas
    // or leaks an active WebGL context.
    let aborted = false;
    const stage = new StageManager();

    void stage.init(
      container,
      () => aborted,
      (x, y) => {
        if (!aborted) {
          setPosition({ x: Math.round(x), y: Math.round(y) });
        }
      },
    );

    return () => {
      aborted = true;
      stage.destroy();
    };
  }, []);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        backgroundColor: COLORS.canvasBg.cssRef,
      }}
    >
      <div
        ref={containerRef}
        data-testid="canvas-viewport"
        style={{
          width: '100%',
          height: '100%',
        }}
      />
      <aside
        style={{
          position: 'absolute',
          top: '0.75rem',
          left: '0.75rem',
          padding: '0.5rem 0.75rem',
          borderRadius: '0.5rem',
          backgroundColor: 'rgba(15, 23, 42, 0.8)',
          border: `1px solid ${COLORS.wallFill.hex}`,
          color: COLORS.avatarLocal.hex,
          fontSize: '0.8rem',
          pointerEvents: 'none',
          userSelect: 'none',
        }}
      >
        Pos: ({position.x}, {position.y}) &middot; WASD / Arrows &middot;{' '}
        {PHYSICS_CONFIG.movementSpeed} px/s
      </aside>
    </div>
  );
}
