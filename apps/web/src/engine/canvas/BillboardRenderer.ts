/**
 * @fileoverview Semi-3D pixel billboard & wall-poster renderer integrated into
 * `YSortedWorldLayer` and `WorldHudLayer`. Renders crisp room-matched frames
 * (corkboard pins, wooden easel bevels, glowing digital screens), multi-poster
 * count pips (`1/3`), updated pulse dots, and subtle placement highlights only
 * when a `manage_posters` user activates Place Poster mode.
 * @module @collab/web/engine/canvas/BillboardRenderer
 * @see R1.3 — Designated wall posters & information billboards
 * @see D2.1 — Crisp pixel rendering (`roundPixels`, palette tokens)
 */

import type { BillboardSlot, PosterItem } from '@collab/shared';
import { Container, Graphics, Text } from 'pixi.js';
import { COLORS, type ColorTokenKey } from '../../config/colors.config';
import { resolveThemeColor } from '../../config/themeBridge';

export interface BillboardViewHandle {
  readonly root: Container;
  readonly updatePosters: (posters: readonly PosterItem[], placeMode: boolean) => void;
  readonly destroy: () => void;
}

function accentHex(token: string): string {
  if (token in COLORS) {
    return resolveThemeColor(token as ColorTokenKey);
  }
  return COLORS.avatarLocal.hex;
}

/**
 * Mounts interactive pixel billboards onto `ySortedLayer` and badge counters on
 * `worldHudLayer`. Clicking any billboard opens `PosterViewerModal` (or editor
 * when Place Poster mode is active).
 */
export function buildBillboardViews(
  slots: readonly BillboardSlot[],
  ySortedLayer: Container,
  worldHudLayer: Container,
  onSelectSlot: (slot: BillboardSlot) => void,
): BillboardViewHandle {
  const root = new Container();
  const hudRoot = new Container();
  ySortedLayer.addChild(root);
  worldHudLayer.addChild(hudRoot);

  const slotEntries = slots.map((slot) => {
    const frame = new Graphics();
    frame.eventMode = 'static';
    frame.cursor = 'pointer';
    frame.zIndex = slot.worldY + slot.height;
    frame.on('pointertap', () => onSelectSlot(slot));
    ySortedLayer.addChild(frame);

    const pip = new Text({
      text: '',
      style: {
        fill: COLORS.uiText.hex,
        fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
        fontSize: 9,
        fontWeight: '700',
        stroke: { color: COLORS.wallOutline.hex, width: 3 },
      },
    });
    pip.anchor.set(0.5, 0.5);
    pip.position.set(Math.round(slot.worldX + slot.width / 2), Math.round(slot.worldY - 8));
    hudRoot.addChild(pip);

    const pulseDot = new Graphics();
    hudRoot.addChild(pulseDot);

    return { slot, frame, pip, pulseDot };
  });

  const drawSlot = (
    slot: BillboardSlot,
    frame: Graphics,
    pip: Text,
    pulseDot: Graphics,
    slotPosters: readonly PosterItem[],
    placeMode: boolean,
  ): void => {
    frame.clear();
    pulseDot.clear();

    const { worldX: x, worldY: y, width: w, height: h, surface } = slot;
    const isDigital = surface === 'digital_screen';
    const isEasel = surface === 'easel';

    if (isEasel) {
      // Wooden A-frame easel legs below board
      frame.rect(x + 12, y + h - 4, 5, 16).fill({ color: COLORS.woodDark.hex });
      frame.rect(x + w - 17, y + h - 4, 5, 16).fill({ color: COLORS.woodDark.hex });
    }

    const frameCol = isDigital
      ? COLORS.uiPanel.hex
      : isEasel
        ? COLORS.woodFront.hex
        : COLORS.woodDark.hex;
    const innerCol = isDigital ? COLORS.floorVideoA.hex : COLORS.woodTop.hex;

    frame
      .rect(x - 2, y - 2, w + 4, h + 4)
      .fill({ color: COLORS.wallOutline.hex })
      .rect(x, y, w, h)
      .fill({ color: frameCol })
      .rect(x + 4, y + 4, w - 8, h - 8)
      .fill({ color: innerCol });

    if (slotPosters.length > 0) {
      const topPoster = slotPosters[0]!;
      const col = accentHex(topPoster.accentColorToken);
      frame
        .rect(x + 8, y + 8, w - 16, h - 16)
        .fill({ color: isDigital ? COLORS.uiSurface.hex : COLORS.floorAtriumA.hex })
        .rect(x + 8, y + 8, w - 16, 5)
        .fill({ color: col })
        .rect(x + 12, y + 18, Math.max(12, w - 28), 3)
        .fill({ color: isDigital ? COLORS.uiText.hex : COLORS.wallOutline.hex, alpha: 0.75 })
        .rect(x + 12, y + 24, Math.max(10, (w - 28) * 0.72), 2)
        .fill({ color: isDigital ? COLORS.uiTextMuted.hex : COLORS.wallFill.hex, alpha: 0.75 });

      if (!isDigital) {
        // Tiny red thumbtack pin at top center
        frame.rect(Math.round(x + w / 2 - 2), y + 6, 4, 4).fill({ color: COLORS.ledRed.hex });
      }

      pip.visible = true;
      pip.text = `1/${slotPosters.length}`;
      pulseDot
        .circle(x + w - 4, y - 4, 4)
        .fill({ color: COLORS.zoneHighlight.hex });
    } else {
      pip.visible = placeMode;
      pip.text = placeMode ? '+ POST' : '';
    }

    if (placeMode) {
      frame
        .rect(x - 4, y - 4, w + 8, h + 8)
        .stroke({ color: COLORS.zoneHighlight.hex, width: 2, alpha: 0.9 });
    }
  };

  const updatePosters = (posters: readonly PosterItem[], placeMode: boolean): void => {
    for (const entry of slotEntries) {
      const slotPosters = posters.filter((p) => p.slotId === entry.slot.slotId);
      drawSlot(entry.slot, entry.frame, entry.pip, entry.pulseDot, slotPosters, placeMode);
    }
  };

  updatePosters([], false);

  return {
    root,
    updatePosters,
    destroy: () => {
      for (const entry of slotEntries) {
        entry.frame.parent?.removeChild(entry.frame);
        entry.frame.destroy();
        entry.pip.destroy();
        entry.pulseDot.destroy();
      }
      root.destroy({ children: false });
      hudRoot.destroy({ children: true });
    },
  };
}
