-- ============================================================================
-- DropLink Migration (0002_add_ios_macos_platforms.sql)
-- Adds first-class 'ios' and 'macos' platform support to devices & transfer_history.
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
