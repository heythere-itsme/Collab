-- ============================================================================
-- DB1.6 — LOCAL DEVELOPMENT SEED DATA ONLY
-- WARNING: Do NOT run against production databases.
-- Seeds safe campus rooms matching `office-floorplan.json` zones and default
-- RBAC system role templates matching `roomAccessStore.ts`.
-- ============================================================================

-- Sample room slugs aligned with the 80x56 campus floorplan.
INSERT INTO public.rooms (slug, name, settings)
VALUES
  ('lobby-1', 'Central Atrium & Reception', jsonb_build_object('zoneId', 'atrium-lobby', 'capacity', 40)),
  ('hq', 'Main Spatial Cowork HQ', jsonb_build_object('zoneId', 'atrium-lobby', 'capacity', 60)),
  ('cubicle-west', 'Open Cubicle Wing', jsonb_build_object('zoneId', 'cubicle-west', 'capacity', 24)),
  ('cafeteria-ne', 'Cafeteria & Coffee Bar', jsonb_build_object('zoneId', 'cafeteria-ne', 'capacity', 30)),
  ('lounge-sw', 'Collaborative Lounge', jsonb_build_object('zoneId', 'lounge-sw', 'capacity', 24)),
  ('private-pod-1', 'Private Pod 1', jsonb_build_object('zoneId', 'private-pod-1', 'capacity', 4)),
  ('private-pod-2', 'Private Pod 2', jsonb_build_object('zoneId', 'private-pod-2', 'capacity', 4)),
  ('private-pod-3', 'Private Pod 3', jsonb_build_object('zoneId', 'private-pod-3', 'capacity', 4)),
  ('private-pod-4', 'Private Pod 4', jsonb_build_object('zoneId', 'private-pod-4', 'capacity', 4)),
  ('video-stage-se', 'Town Hall Stage', jsonb_build_object('zoneId', 'video-stage-se', 'capacity', 50)),
  ('video-pod-se', 'Huddle Video Pod', jsonb_build_object('zoneId', 'video-pod-se', 'capacity', 12))
ON CONFLICT (slug) DO NOTHING;

-- Seed default system role templates for every seeded room.
INSERT INTO public.room_roles (room_id, name, badge_color_token, permissions, priority, is_system)
SELECT
  r.id,
  tpl.name,
  tpl.badge_color_token,
  tpl.permissions,
  tpl.priority,
  true
FROM public.rooms r
CROSS JOIN (
  VALUES
    (
      'Event Host',
      'avatarLocal',
      ARRAY['host_stage_events', 'manage_announcements', 'broadcast_megaphone', 'manage_invites'],
      60
    ),
    (
      'Moderator',
      'uiAmber',
      ARRAY['kick_member', 'ban_member', 'server_mute_member', 'moderate_chat', 'view_reports_and_modlog', 'remove_any_poster'],
      80
    ),
    (
      'Info Lead',
      'zoneHighlight',
      ARRAY['manage_posters', 'manage_announcements', 'remove_any_poster'],
      40
    ),
    (
      'Private Host',
      'avatarRemote',
      ARRAY['create_private_room', 'manage_invites'],
      30
    ),
    (
      'Member',
      'wallFill',
      ARRAY[]::text[],
      0
    )
) AS tpl(name, badge_color_token, permissions, priority)
ON CONFLICT (room_id, name) DO NOTHING;
