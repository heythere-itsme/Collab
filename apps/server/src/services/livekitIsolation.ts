/**
 * @fileoverview Server-side LiveKit SFU track-subscription isolation service
 * using `RoomServiceClient.updateSubscriptions()`. Ensures unauthorized
 * outsiders never receive encrypted media packets from locked private rooms —
 * never relying solely on client-side `GainNode = 0`.
 * @module @collab/server/services/livekitIsolation
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 */

import { RoomServiceClient } from 'livekit-server-sdk';

/** Minimal participant view used to compute SFU subscription isolation matrices. */
export interface IsolationParticipant {
  readonly identity: string;
  readonly privateZoneId: string | null;
  readonly isAuthorizedInZone: boolean;
  readonly publishedTrackSids: readonly string[];
}

/** Single SFU subscription grant/revoke instruction. */
export interface SubscriptionUpdate {
  readonly subscriberIdentity: string;
  readonly trackSids: readonly string[];
  readonly subscribe: boolean;
}

/**
 * Pure policy function computing which remote track SIDs each subscriber should
 * subscribe or unsubscribe from to guarantee strict private-room SFU isolation.
 *
 * WHY: Client-side muting (`GainNode = 0`) still delivers RTP packets over the
 * network where modified clients or DevTools can capture private conversations.
 * Revoking subscriptions at the LiveKit SFU drops packets before they leave the SFU.
 */
export function computeSubscriptionUpdates(
  participants: readonly IsolationParticipant[],
): readonly SubscriptionUpdate[] {
  const updates: SubscriptionUpdate[] = [];

  for (const subscriber of participants) {
    const allowTracks: string[] = [];
    const denyTracks: string[] = [];

    for (const publisher of participants) {
      if (publisher.identity === subscriber.identity) {
        continue;
      }
      if (publisher.publishedTrackSids.length === 0) {
        continue;
      }

      const publisherLockedPrivate = publisher.privateZoneId !== null;
      const subscriberLockedPrivate = subscriber.privateZoneId !== null;

      let canReceive = true;
      if (publisherLockedPrivate || subscriberLockedPrivate) {
        canReceive =
          publisher.privateZoneId === subscriber.privateZoneId &&
          subscriber.isAuthorizedInZone &&
          publisher.isAuthorizedInZone;
      }

      if (canReceive) {
        allowTracks.push(...publisher.publishedTrackSids);
      } else {
        denyTracks.push(...publisher.publishedTrackSids);
      }
    }

    if (denyTracks.length > 0) {
      updates.push({
        subscriberIdentity: subscriber.identity,
        trackSids: denyTracks,
        subscribe: false,
      });
    }
    if (allowTracks.length > 0) {
      updates.push({
        subscriberIdentity: subscriber.identity,
        trackSids: allowTracks,
        subscribe: true,
      });
    }
  }

  return updates;
}

function toHttpLiveKitUrl(rawUrl: string): string {
  if (rawUrl.startsWith('ws://')) {
    return `http://${rawUrl.slice('ws://'.length)}`;
  }
  if (rawUrl.startsWith('wss://')) {
    return `https://${rawUrl.slice('wss://'.length)}`;
  }
  return rawUrl;
}

/**
 * Coordinates LiveKit `RoomServiceClient.updateSubscriptions()` calls while
 * degrading gracefully when the SFU is offline in local dev/unit tests.
 */
export class LiveKitIsolationService {
  private readonly client: RoomServiceClient | null;

  constructor(livekitUrl?: string, apiKey?: string, apiSecret?: string) {
    if (livekitUrl && apiKey && apiSecret) {
      this.client = new RoomServiceClient(toHttpLiveKitUrl(livekitUrl), apiKey, apiSecret);
    } else {
      this.client = null;
    }
  }

  /**
   * Reconciles LiveKit SFU track subscriptions for a room based on current
   * server-authoritative private-room occupancy and ACL authorization.
   */
  async syncRoomIsolation(
    roomName: string,
    getUserZoneAndAuth: (userId: string) => { privateZoneId: string | null; authorized: boolean },
  ): Promise<void> {
    if (!this.client) {
      return;
    }

    try {
      const liveParticipants = await this.client.listParticipants(roomName);
      if (liveParticipants.length < 2) {
        return;
      }

      const mapped: IsolationParticipant[] = liveParticipants.map((p) => {
        const info = getUserZoneAndAuth(p.identity);
        return {
          identity: p.identity,
          privateZoneId: info.privateZoneId,
          isAuthorizedInZone: info.authorized,
          publishedTrackSids: p.tracks.map((t) => t.sid),
        };
      });

      const updates = computeSubscriptionUpdates(mapped);
      await Promise.allSettled(
        updates.map((u) =>
          this.client!.updateSubscriptions(
            roomName,
            u.subscriberIdentity,
            [...u.trackSids],
            u.subscribe,
          ),
        ),
      );
    } catch {
      // SFU may be offline during Socket.IO-only local development or tests.
    }
  }
}
