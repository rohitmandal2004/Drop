# DropLink Production Deployment Guide

## 1. Web Frontend (Vercel)

1. Connect the repository to Vercel using [vercel.json](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/vercel.json).
2. Configure environment variables (`VITE_API_BASE_URL`, `VITE_WS_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_PUBLIC_APP_URL`).
3. Build command: `pnpm --filter @droplink/web build` -> output `apps/web/dist`.

## 2. Backend Control Plane (Google Cloud Run)

1. Build container image using [Dockerfile.backend](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/Dockerfile.backend).
2. Deploy with [cloudrun.yaml](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/cloudrun.yaml), injecting secrets via Google Secret Manager (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, `S3_SECRET_ACCESS_KEY`, `TURN_SHARED_SECRET`, `REDIS_URL`).
3. Cloud Run health & readiness probe points to `GET /health`. Enable WebSocket session support (Cloud Run HTTP/2 & WebSockets enabled by default, set request timeout >= 3600s for long-lived signaling sockets).

## 3. Database (Supabase PostgreSQL)

1. Apply [0001_initial_schema.sql](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/supabase/migrations/0001_initial_schema.sql) via Supabase CLI (`supabase db push`) or SQL Editor.
2. Verify Row Level Security (`ENABLE ROW LEVEL SECURITY`) is active on all 8 tables (`profiles`, `devices`, `transfer_sessions`, `transfers`, `transfer_chunks`, `shared_links`, `transfer_history`, `blocked_devices`).

## 4. Redis (Managed Redis)

- Provision Memorystore / Upstash / Redis Cloud with TLS enabled and `REDIS_URL=rediss://...`.
- Reference baseline settings in [redis.conf](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/redis/redis.conf).

## 5. Object Storage (S3-Compatible)

1. Create bucket `droplink-transfers` with Server-Side Encryption enabled.
2. Apply CORS rules from [cors.json](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/storage/cors.json) (exposing `ETag` header for multipart completion).
3. Apply automatic expiration rules from [lifecycle.json](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/storage/lifecycle.json) (aborts incomplete multipart uploads after 1 day; expires `transfers/` objects after 7 days).

## 6. TURN Server (`coturn`)

1. Provision a dedicated VM with public IPv4/IPv6 and open ports `3478/udp`, `3478/tcp`, `5349/tcp` (TURNS), and relay range `49152-65535/udp`.
2. Configure `coturn` from [turnserver.conf.template](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/turn/turnserver.conf.template) with the same `TURN_SHARED_SECRET` configured in Cloud Run.

## 7. Windows Desktop & Android Releases

- **Windows (Tauri 2)**: Run `pnpm --filter @droplink/desktop tauri build` in CI with `TAURI_SIGNING_PRIVATE_KEY` and Windows Authenticode certificate configured in GitHub Secrets.
- **Android**: Run `./gradlew bundleRelease` in `apps/android` with signing keystore credentials supplied via CI environment secrets (never committed to git).
