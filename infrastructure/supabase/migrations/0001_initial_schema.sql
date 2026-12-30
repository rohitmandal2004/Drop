-- ============================================================================
-- DropLink Initial Database Migration (0001_initial_schema.sql)
-- Idempotent: safe to re-run or run on a Supabase project with an existing
-- public.profiles table.
-- Tables: profiles, devices, transfer_sessions, transfers, transfer_chunks,
--         shared_links, transfer_history, blocked_devices
-- Never stores file binary contents or permanent storage credentials.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Helper trigger function to maintain updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. profiles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL DEFAULT 'DropLink User' CHECK (char_length(display_name) BETWEEN 1 AND 80),
    avatar_url TEXT,
    storage_quota_bytes BIGINT NOT NULL DEFAULT 10737418240 CHECK (storage_quota_bytes >= 0),
    storage_used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (storage_used_bytes >= 0),
    default_chunk_size INTEGER NOT NULL DEFAULT 262144 CHECK (default_chunk_size BETWEEN 16384 AND 1048576),
    default_max_in_flight INTEGER NOT NULL DEFAULT 8 CHECK (default_max_in_flight BETWEEN 1 AND 32),
    require_cloud_consent BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure DropLink columns exist if public.profiles was created earlier by a Supabase starter template
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT 'DropLink User',
    ADD COLUMN IF NOT EXISTS avatar_url TEXT,
    ADD COLUMN IF NOT EXISTS storage_quota_bytes BIGINT NOT NULL DEFAULT 10737418240,
    ADD COLUMN IF NOT EXISTS storage_used_bytes BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS default_chunk_size INTEGER NOT NULL DEFAULT 262144,
    ADD COLUMN IF NOT EXISTS default_max_in_flight INTEGER NOT NULL DEFAULT 8,
    ADD COLUMN IF NOT EXISTS require_cloud_consent BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
    ON public.profiles FOR SELECT
    USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own"
    ON public.profiles FOR INSERT
    WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
    ON public.profiles FOR UPDATE
    USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

-- ----------------------------------------------------------------------------
-- 2. devices
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    device_name TEXT NOT NULL CHECK (char_length(device_name) BETWEEN 1 AND 100),
    platform TEXT NOT NULL CHECK (platform IN ('web', 'windows', 'macos', 'android', 'ios')),
    device_fingerprint TEXT NOT NULL CHECK (char_length(device_fingerprint) BETWEEN 16 AND 128),
    public_key_jwk JSONB,
    app_version TEXT,
    is_trusted BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, device_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_devices_user_id ON public.devices(user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_devices_last_seen ON public.devices(last_seen_at DESC);

DROP TRIGGER IF EXISTS trg_devices_updated_at ON public.devices;
CREATE TRIGGER trg_devices_updated_at
    BEFORE UPDATE ON public.devices
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "devices_select_own" ON public.devices;
CREATE POLICY "devices_select_own"
    ON public.devices FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "devices_insert_own" ON public.devices;
CREATE POLICY "devices_insert_own"
    ON public.devices FOR INSERT
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "devices_update_own" ON public.devices;
CREATE POLICY "devices_update_own"
    ON public.devices FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "devices_delete_own" ON public.devices;
CREATE POLICY "devices_delete_own"
    ON public.devices FOR DELETE
    USING (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 3. transfer_sessions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transfer_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    creator_device_id UUID NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
    peer_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    peer_device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'pending_approval', 'paired', 'closed', 'expired')),
    pairing_method TEXT NOT NULL CHECK (pairing_method IN ('code', 'qr', 'direct_invite')),
    approved_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_creator_user ON public.transfer_sessions(creator_user_id, status);
CREATE INDEX IF NOT EXISTS idx_sessions_peer_user ON public.transfer_sessions(peer_user_id, status);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON public.transfer_sessions(expires_at)
    WHERE status IN ('open', 'pending_approval', 'paired');

DROP TRIGGER IF EXISTS trg_transfer_sessions_updated_at ON public.transfer_sessions;
CREATE TRIGGER trg_transfer_sessions_updated_at
    BEFORE UPDATE ON public.transfer_sessions
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.transfer_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sessions_select_participant" ON public.transfer_sessions;
CREATE POLICY "sessions_select_participant"
    ON public.transfer_sessions FOR SELECT
    USING (auth.uid() = creator_user_id OR auth.uid() = peer_user_id);

DROP POLICY IF EXISTS "sessions_insert_creator" ON public.transfer_sessions;
CREATE POLICY "sessions_insert_creator"
    ON public.transfer_sessions FOR INSERT
    WITH CHECK (auth.uid() = creator_user_id);

DROP POLICY IF EXISTS "sessions_update_participant" ON public.transfer_sessions;
CREATE POLICY "sessions_update_participant"
    ON public.transfer_sessions FOR UPDATE
    USING (auth.uid() = creator_user_id OR auth.uid() = peer_user_id)
    WITH CHECK (auth.uid() = creator_user_id OR auth.uid() = peer_user_id);

DROP POLICY IF EXISTS "sessions_delete_creator" ON public.transfer_sessions;
CREATE POLICY "sessions_delete_creator"
    ON public.transfer_sessions FOR DELETE
    USING (auth.uid() = creator_user_id);

-- ----------------------------------------------------------------------------
-- 4. transfers
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES public.transfer_sessions(id) ON DELETE SET NULL,
    sender_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    sender_device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
    receiver_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    receiver_device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
    transport_mode TEXT NOT NULL CHECK (transport_mode IN ('p2p', 'turn', 'cloud')),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending', 'negotiating', 'awaiting_consent',
            'active', 'paused', 'completed', 'failed', 'cancelled'
        )),
    total_files INTEGER NOT NULL DEFAULT 1 CHECK (total_files >= 1),
    total_bytes BIGINT NOT NULL CHECK (total_bytes >= 0),
    bytes_transferred BIGINT NOT NULL DEFAULT 0 CHECK (bytes_transferred >= 0),
    chunk_size INTEGER NOT NULL DEFAULT 262144 CHECK (chunk_size BETWEEN 16384 AND 1048576),
    file_manifest JSONB NOT NULL DEFAULT '[]'::jsonb,
    cloud_object_key TEXT,
    cloud_upload_id TEXT,
    is_e2ee BOOLEAN NOT NULL DEFAULT FALSE,
    cloud_consent_granted_at TIMESTAMPTZ,
    error_code TEXT,
    error_message TEXT,
    expires_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transfers_sender ON public.transfers(sender_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_receiver ON public.transfers(receiver_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_session ON public.transfers(session_id);
CREATE INDEX IF NOT EXISTS idx_transfers_expires ON public.transfers(expires_at) WHERE expires_at IS NOT NULL;

DROP TRIGGER IF EXISTS trg_transfers_updated_at ON public.transfers;
CREATE TRIGGER trg_transfers_updated_at
    BEFORE UPDATE ON public.transfers
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "transfers_select_participant" ON public.transfers;
CREATE POLICY "transfers_select_participant"
    ON public.transfers FOR SELECT
    USING (auth.uid() = sender_user_id OR auth.uid() = receiver_user_id);

DROP POLICY IF EXISTS "transfers_insert_sender" ON public.transfers;
CREATE POLICY "transfers_insert_sender"
    ON public.transfers FOR INSERT
    WITH CHECK (auth.uid() = sender_user_id);

DROP POLICY IF EXISTS "transfers_update_participant" ON public.transfers;
CREATE POLICY "transfers_update_participant"
    ON public.transfers FOR UPDATE
    USING (auth.uid() = sender_user_id OR auth.uid() = receiver_user_id)
    WITH CHECK (auth.uid() = sender_user_id OR auth.uid() = receiver_user_id);

-- ----------------------------------------------------------------------------
-- 5. transfer_chunks (metadata only; used for resume & multipart tracking)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transfer_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transfer_id UUID NOT NULL REFERENCES public.transfers(id) ON DELETE CASCADE,
    file_id UUID NOT NULL,
    chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
    byte_offset BIGINT NOT NULL CHECK (byte_offset >= 0),
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    etag_or_crc32 TEXT,
    status TEXT NOT NULL DEFAULT 'acknowledged'
        CHECK (status IN ('pending', 'uploaded', 'acknowledged')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (transfer_id, file_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_transfer_chunks_lookup
    ON public.transfer_chunks(transfer_id, file_id, chunk_index);

ALTER TABLE public.transfer_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "transfer_chunks_select_participant" ON public.transfer_chunks;
CREATE POLICY "transfer_chunks_select_participant"
    ON public.transfer_chunks FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.transfers t
            WHERE t.id = transfer_id
              AND (t.sender_user_id = auth.uid() OR t.receiver_user_id = auth.uid())
        )
    );

DROP POLICY IF EXISTS "transfer_chunks_insert_participant" ON public.transfer_chunks;
CREATE POLICY "transfer_chunks_insert_participant"
    ON public.transfer_chunks FOR INSERT
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.transfers t
            WHERE t.id = transfer_id
              AND (t.sender_user_id = auth.uid() OR t.receiver_user_id = auth.uid())
        )
    );

DROP POLICY IF EXISTS "transfer_chunks_update_participant" ON public.transfer_chunks;
CREATE POLICY "transfer_chunks_update_participant"
    ON public.transfer_chunks FOR UPDATE
    USING (
        EXISTS (
            SELECT 1 FROM public.transfers t
            WHERE t.id = transfer_id
              AND (t.sender_user_id = auth.uid() OR t.receiver_user_id = auth.uid())
        )
    );

-- ----------------------------------------------------------------------------
-- 6. shared_links (temporary expiring cloud shares)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shared_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    transfer_id UUID NOT NULL REFERENCES public.transfers(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    is_e2ee BOOLEAN NOT NULL DEFAULT FALSE,
    max_downloads INTEGER CHECK (max_downloads IS NULL OR max_downloads > 0),
    download_count INTEGER NOT NULL DEFAULT 0 CHECK (download_count >= 0),
    password_hash TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shared_links_owner ON public.shared_links(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_links_expires ON public.shared_links(expires_at) WHERE revoked_at IS NULL;

DROP TRIGGER IF EXISTS trg_shared_links_updated_at ON public.shared_links;
CREATE TRIGGER trg_shared_links_updated_at
    BEFORE UPDATE ON public.shared_links
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.shared_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shared_links_select_owner" ON public.shared_links;
CREATE POLICY "shared_links_select_owner"
    ON public.shared_links FOR SELECT
    USING (auth.uid() = owner_user_id);

DROP POLICY IF EXISTS "shared_links_insert_owner" ON public.shared_links;
CREATE POLICY "shared_links_insert_owner"
    ON public.shared_links FOR INSERT
    WITH CHECK (auth.uid() = owner_user_id);

DROP POLICY IF EXISTS "shared_links_update_owner" ON public.shared_links;
CREATE POLICY "shared_links_update_owner"
    ON public.shared_links FOR UPDATE
    USING (auth.uid() = owner_user_id)
    WITH CHECK (auth.uid() = owner_user_id);

DROP POLICY IF EXISTS "shared_links_delete_owner" ON public.shared_links;
CREATE POLICY "shared_links_delete_owner"
    ON public.shared_links FOR DELETE
    USING (auth.uid() = owner_user_id);

-- ----------------------------------------------------------------------------
-- 7. transfer_history (immutable audit summary visible to participants)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.transfer_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transfer_id UUID REFERENCES public.transfers(id) ON DELETE SET NULL,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('sent', 'received')),
    peer_device_name TEXT,
    peer_platform TEXT CHECK (peer_platform IN ('web', 'windows', 'macos', 'android', 'ios')),
    transport_mode TEXT NOT NULL CHECK (transport_mode IN ('p2p', 'turn', 'cloud')),
    file_name TEXT NOT NULL,
    file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes >= 0),
    sha256_verified BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'cancelled')),
    average_speed_bps BIGINT,
    duration_ms INTEGER,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transfer_history_user ON public.transfer_history(user_id, recorded_at DESC);

ALTER TABLE public.transfer_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "transfer_history_select_own" ON public.transfer_history;
CREATE POLICY "transfer_history_select_own"
    ON public.transfer_history FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "transfer_history_insert_own" ON public.transfer_history;
CREATE POLICY "transfer_history_insert_own"
    ON public.transfer_history FOR INSERT
    WITH CHECK (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- 8. blocked_devices
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.blocked_devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    blocked_device_id UUID REFERENCES public.devices(id) ON DELETE CASCADE,
    blocked_fingerprint TEXT NOT NULL,
    reason TEXT,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, blocked_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_blocked_devices_user ON public.blocked_devices(user_id);

ALTER TABLE public.blocked_devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "blocked_devices_manage_own" ON public.blocked_devices;
CREATE POLICY "blocked_devices_manage_own"
    ON public.blocked_devices FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);
