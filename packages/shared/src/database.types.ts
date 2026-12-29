/**
 * @fileoverview Supabase PostgreSQL generated TypeScript schema definitions for
 * Spatial Cowork (`public` schema). Regenerate against a running local stack
 * via `pnpm db:types` (`supabase gen types typescript --local > packages/shared/src/database.types.ts`).
 * @module @collab/shared/database.types
 * @see DB1.1 — Supabase project setup & `db:types` generation
 * @see DB1.2 — PostgreSQL schema migration for profiles, prefs, blocks & RBAC
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  __InternalSupabase: {
    PostgrestVersion: '12';
  };
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          username: string;
          display_name: string;
          status: 'available' | 'focus' | 'in_call' | 'brb' | 'away';
          status_note: string;
          avatar_appearance: Json;
          avatar_photo_url: string | null;
          timezone: string;
          home_room_slug: string | null;
          home_desk_id: string | null;
          last_zone_id: string | null;
          last_x: number | null;
          last_y: number | null;
          is_guest: boolean;
          last_seen_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          username: string;
          display_name: string;
          status?: 'available' | 'focus' | 'in_call' | 'brb' | 'away';
          status_note?: string;
          avatar_appearance?: Json;
          avatar_photo_url?: string | null;
          timezone?: string;
          home_room_slug?: string | null;
          home_desk_id?: string | null;
          last_zone_id?: string | null;
          last_x?: number | null;
          last_y?: number | null;
          is_guest?: boolean;
          last_seen_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          username?: string;
          display_name?: string;
          status?: 'available' | 'focus' | 'in_call' | 'brb' | 'away';
          status_note?: string;
          avatar_appearance?: Json;
          avatar_photo_url?: string | null;
          timezone?: string;
          home_room_slug?: string | null;
          home_desk_id?: string | null;
          last_zone_id?: string | null;
          last_x?: number | null;
          last_y?: number | null;
          is_guest?: boolean;
          last_seen_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_private: {
        Row: {
          user_id: string;
          email: string | null;
          terms_accepted_at: string | null;
          is_suspended: boolean;
          metadata: Json;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          email?: string | null;
          terms_accepted_at?: string | null;
          is_suspended?: boolean;
          metadata?: Json;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          email?: string | null;
          terms_accepted_at?: string | null;
          is_suspended?: boolean;
          metadata?: Json;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_private_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      user_preferences: {
        Row: {
          user_id: string;
          audio_input_device_id: string | null;
          audio_output_device_id: string | null;
          noise_suppression: boolean;
          push_to_talk_enabled: boolean;
          push_to_talk_key: string;
          master_volume: number;
          eco_mode_enabled: boolean;
          chime_enabled: boolean;
          reduced_motion: boolean;
          show_timezone_on_hover: boolean;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          audio_input_device_id?: string | null;
          audio_output_device_id?: string | null;
          noise_suppression?: boolean;
          push_to_talk_enabled?: boolean;
          push_to_talk_key?: string;
          master_volume?: number;
          eco_mode_enabled?: boolean;
          chime_enabled?: boolean;
          reduced_motion?: boolean;
          show_timezone_on_hover?: boolean;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          audio_input_device_id?: string | null;
          audio_output_device_id?: string | null;
          noise_suppression?: boolean;
          push_to_talk_enabled?: boolean;
          push_to_talk_key?: string;
          master_volume?: number;
          eco_mode_enabled?: boolean;
          chime_enabled?: boolean;
          reduced_motion?: boolean;
          show_timezone_on_hover?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_preferences_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      user_blocks: {
        Row: {
          blocker_id: string;
          blocked_id: string;
          reason: string;
          created_at: string;
        };
        Insert: {
          blocker_id: string;
          blocked_id: string;
          reason?: string;
          created_at?: string;
        };
        Update: {
          blocker_id?: string;
          blocked_id?: string;
          reason?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_blocks_blocker_id_fkey';
            columns: ['blocker_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_blocks_blocked_id_fkey';
            columns: ['blocked_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      rooms: {
        Row: {
          id: string;
          slug: string;
          name: string;
          creator_id: string | null;
          settings: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          slug: string;
          name: string;
          creator_id?: string | null;
          settings?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          slug?: string;
          name?: string;
          creator_id?: string | null;
          settings?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'rooms_creator_id_fkey';
            columns: ['creator_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      room_roles: {
        Row: {
          id: string;
          room_id: string;
          name: string;
          badge_color_token: string;
          permissions: string[];
          priority: number;
          is_system: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          room_id: string;
          name: string;
          badge_color_token?: string;
          permissions?: string[];
          priority?: number;
          is_system?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          room_id?: string;
          name?: string;
          badge_color_token?: string;
          permissions?: string[];
          priority?: number;
          is_system?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'room_roles_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
        ];
      };
      room_member_roles: {
        Row: {
          room_id: string;
          user_id: string;
          role_id: string;
          granted_by: string | null;
          created_at: string;
        };
        Insert: {
          room_id: string;
          user_id: string;
          role_id: string;
          granted_by?: string | null;
          created_at?: string;
        };
        Update: {
          room_id?: string;
          user_id?: string;
          role_id?: string;
          granted_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'room_member_roles_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'room_member_roles_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'room_member_roles_role_id_fkey';
            columns: ['role_id'];
            isOneToOne: false;
            referencedRelation: 'room_roles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'room_member_roles_granted_by_fkey';
            columns: ['granted_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      room_bans: {
        Row: {
          room_id: string;
          user_id: string;
          banned_by: string | null;
          reason: string;
          expires_at: string | null;
          created_at: string;
        };
        Insert: {
          room_id: string;
          user_id: string;
          banned_by?: string | null;
          reason?: string;
          expires_at?: string | null;
          created_at?: string;
        };
        Update: {
          room_id?: string;
          user_id?: string;
          banned_by?: string | null;
          reason?: string;
          expires_at?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'room_bans_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'room_bans_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'room_bans_banned_by_fkey';
            columns: ['banned_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      user_reports: {
        Row: {
          id: string;
          room_id: string | null;
          reporter_id: string | null;
          target_user_id: string | null;
          target_type: 'user' | 'chat_message' | 'poster';
          target_ref_id: string;
          category:
            | 'harassment'
            | 'spam'
            | 'inappropriate_content'
            | 'audio_disruption'
            | 'impersonation'
            | 'other';
          description: string;
          evidence_snapshot: Json;
          status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
          resolved_by: string | null;
          resolution_note: string;
          created_at: string;
          resolved_at: string | null;
        };
        Insert: {
          id?: string;
          room_id?: string | null;
          reporter_id?: string | null;
          target_user_id?: string | null;
          target_type: 'user' | 'chat_message' | 'poster';
          target_ref_id: string;
          category:
            | 'harassment'
            | 'spam'
            | 'inappropriate_content'
            | 'audio_disruption'
            | 'impersonation'
            | 'other';
          description?: string;
          evidence_snapshot?: Json;
          status?: 'open' | 'reviewing' | 'resolved' | 'dismissed';
          resolved_by?: string | null;
          resolution_note?: string;
          created_at?: string;
          resolved_at?: string | null;
        };
        Update: {
          id?: string;
          room_id?: string | null;
          reporter_id?: string | null;
          target_user_id?: string | null;
          target_type?: 'user' | 'chat_message' | 'poster';
          target_ref_id?: string;
          category?:
            | 'harassment'
            | 'spam'
            | 'inappropriate_content'
            | 'audio_disruption'
            | 'impersonation'
            | 'other';
          description?: string;
          evidence_snapshot?: Json;
          status?: 'open' | 'reviewing' | 'resolved' | 'dismissed';
          resolved_by?: string | null;
          resolution_note?: string;
          created_at?: string;
          resolved_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'user_reports_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_reports_reporter_id_fkey';
            columns: ['reporter_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_reports_target_user_id_fkey';
            columns: ['target_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_reports_resolved_by_fkey';
            columns: ['resolved_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      moderation_audit_log: {
        Row: {
          id: number;
          room_id: string | null;
          actor_id: string | null;
          action: string;
          target_user_id: string | null;
          details: Json;
          created_at: string;
        };
        Insert: {
          id?: never;
          room_id?: string | null;
          actor_id?: string | null;
          action: string;
          target_user_id?: string | null;
          details?: Json;
          created_at?: string;
        };
        Update: {
          id?: never;
          room_id?: string | null;
          actor_id?: string | null;
          action?: string;
          target_user_id?: string | null;
          details?: Json;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'moderation_audit_log_room_id_fkey';
            columns: ['room_id'];
            isOneToOne: false;
            referencedRelation: 'rooms';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'moderation_audit_log_actor_id_fkey';
            columns: ['actor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'moderation_audit_log_target_user_id_fkey';
            columns: ['target_user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

export type PublicSchema = Database['public'];

export type Tables<T extends keyof PublicSchema['Tables']> = PublicSchema['Tables'][T]['Row'];
export type TablesInsert<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T]['Insert'];
export type TablesUpdate<T extends keyof PublicSchema['Tables']> =
  PublicSchema['Tables'][T]['Update'];
