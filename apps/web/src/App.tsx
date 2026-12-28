/**
 * @fileoverview Root React 19 component for the Collab Canvas MVP shell.
 * @module @collab/web/App
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

import type { ReactElement } from 'react';
import { CoordinatesSchema } from '@collab/shared';
import { COLORS } from './config/colors.config';
import { PHYSICS_CONFIG } from './config/physics.config';

const INITIAL_SPAWN = CoordinatesSchema.parse({ x: 0, y: 0 });

/**
 * Renders the initial Step 1.1 bootstrap screen verifying config and shared schema wiring.
 */
export function App(): ReactElement {
  return (
    <main
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        backgroundColor: COLORS.canvasBg.cssRef,
        gap: '0.75rem',
      }}
    >
      <h1 style={{ color: COLORS.avatarLocal.hex }}>Collab Canvas MVP</h1>
      <p>
        Spawn: ({INITIAL_SPAWN.x}, {INITIAL_SPAWN.y}) &middot; Tick Rate:{' '}
        {PHYSICS_CONFIG.tickRateHz} Hz &middot; Speed: {PHYSICS_CONFIG.movementSpeed} px/s
      </p>
    </main>
  );
}
