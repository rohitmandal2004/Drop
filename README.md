# DropLink

**One network. Every device. Share without limits.**

DropLink is a cross-platform file-sharing ecosystem connecting **Web browsers**, **Windows desktop (Tauri 2)**, and **Android (Kotlin + Jetpack Compose)** via direct WebRTC DataChannels, coturn TURN relay, and consented S3-compatible cloud fallback (with optional client-side AES-256-GCM encryption).

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Development Plan](docs/DEVELOPMENT_PLAN.md)
- [Transfer Protocol (v1)](docs/TRANSFER_PROTOCOL.md)
- [Security & Threat Model](docs/SECURITY.md)

## Monorepo Structure

- `apps/web` — React 19 + Vite + TypeScript + Tailwind CSS web client
- `apps/desktop` — Tauri 2 + Rust + React desktop client (independently buildable Cargo project)
- `apps/android` — Kotlin + Jetpack Compose + WebRTC Android client (independently buildable Gradle project)
- `backend` — Python FastAPI REST + WebSocket signaling + Redis + S3 presigned URLs + cleanup workers
- `packages/shared-types` — Canonical cross-package TypeScript contracts
- `packages/transfer-protocol` — Binary framing, chunk sliding window, integrity verification, resume & transports
- `packages/api-client` — Typed REST & WebSocket signaling client
- `packages/design-system` — DropLink dark charcoal & lime tokens and UI primitives
- `packages/validation` — Zod schemas & file metadata sanitization
- `infrastructure` — Supabase migrations + RLS, Redis, coturn, S3 policies, deployment configs
# Drop
