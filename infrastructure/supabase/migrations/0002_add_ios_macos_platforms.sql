-- ============================================================================
-- DropLink Migration (0002_add_ios_macos_platforms.sql)
-- Adds first-class 'ios' and 'macos' platform support and 16 KiB Safari SCTP
-- minimum chunk size support.
-- Run 0001_initial_schema.sql first on a fresh Supabase project.
-- ============================================================================

ALTER TABLE IF EXISTS public.devices
    DROP CONSTRAINT IF EXISTS devices_platform_check;

DO $$
BEGIN
    IF to_regclass('public.devices') IS NOT NULL THEN
        ALTER TABLE public.devices
            ADD CONSTRAINT devices_platform_check
            CHECK (platform IN ('web', 'windows', 'macos', 'android', 'ios'));
    END IF;
END $$;

ALTER TABLE IF EXISTS public.transfer_history
    DROP CONSTRAINT IF EXISTS transfer_history_peer_platform_check;

DO $$
BEGIN
    IF to_regclass('public.transfer_history') IS NOT NULL THEN
        ALTER TABLE public.transfer_history
            ADD CONSTRAINT transfer_history_peer_platform_check
            CHECK (peer_platform IN ('web', 'windows', 'macos', 'android', 'ios'));
    END IF;
END $$;

ALTER TABLE IF EXISTS public.profiles
    DROP CONSTRAINT IF EXISTS profiles_default_chunk_size_check;

DO $$
BEGIN
    IF to_regclass('public.profiles') IS NOT NULL THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT profiles_default_chunk_size_check
            CHECK (default_chunk_size BETWEEN 16384 AND 1048576);
    END IF;
END $$;

ALTER TABLE IF EXISTS public.transfers
    DROP CONSTRAINT IF EXISTS transfers_chunk_size_check;

DO $$
BEGIN
    IF to_regclass('public.transfers') IS NOT NULL THEN
        ALTER TABLE public.transfers
            ADD CONSTRAINT transfers_chunk_size_check
            CHECK (chunk_size BETWEEN 16384 AND 1048576);
    END IF;
END $$;
