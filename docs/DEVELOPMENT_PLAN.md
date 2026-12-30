# DropLink Development Plan

This plan defines the phased, verifiable delivery milestones for building DropLink from foundation to production deployment. Every phase ends with concrete verification checks before proceeding.

---

## Phase 0: Foundation, Specs & Monorepo Scaffold (Current)
**Deliverables**
- `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT_PLAN.md`, `docs/TRANSFER_PROTOCOL.md`, `docs/SECURITY.md`.
- Complete directory structure across `apps/`, `backend/`, `packages/`, `infrastructure/`, `scripts/`, `.github/workflows/`.
- Root `pnpm-workspace.yaml`, `turbo.json`, `package.json`, `tsconfig.base.json`, `.env.example`.
- Initial package configs for `shared-types`, `transfer-protocol`, `api-client`, `design-system`, `validation`.
- Initial FastAPI backend skeleton (`pyproject.toml`, `requirements.txt`, `app/core/config.py`, `app/main.py` health endpoint).
- Initial Tauri 2 Cargo manifest + capabilities and Android Gradle project files.
- Supabase SQL migration `0001_initial_schema.sql` with all 8 tables, indexes, and RLS policies.

**Verification Gate**
- Validate workspace config and JSON/YAML/SQL syntax.
- Confirm Python and TypeScript package manifests resolve cleanly.

---

## Phase 1: Shared Types, Validation & Transfer Protocol Core
**Deliverables**
- `packages/shared-types`: Canonical entities (`Device`, `TransferSession`, `Transfer`, `TransferFile`, `ShareLink`, `TransportMode`, `SignalingMessage`).
- `packages/validation`: Zod schemas for filenames (path-traversal safe), size limits, MIME checks, pairing codes, and protocol messages.
- `packages/transfer-protocol`:
  - Versioned binary + JSON frame encoder/decoder (`transfer_init`, `file_metadata`, `chunk`, `chunk_ack`, `transfer_pause`, `transfer_resume`, `transfer_cancel`, `transfer_complete`, `transfer_error`, `integrity_check`).
  - `ChunkManager` (default 256 KiB, configurable, bounded sliding window of max 8 in-flight chunks).
  - `TransferQueue`, `IntegrityVerifier` (streaming SHA-256), `ResumeManager` (chunk bitmap / manifest reconciliation).
  - `SignalingClient`, `WebRTCTransport`, `CloudTransport`, `ConnectionManager`, `TransferManager`.
- `packages/design-system`: Tokens (`#101210`, `#191D19`, `#202520`, `#B8F36B`, `#F4F6F0`, `#92998F`, `#303730`, `#75D69A`, `#FF7474`), typography, and base components.

**Verification Gate**
- Unit tests (`vitest`) covering frame serialization/deserialization, boundary validation, out-of-order/duplicate chunk rejection, resume manifest reconciliation, SHA-256 verification, and sliding-window backpressure.

---

## Phase 2: Backend APIs, Auth & Distributed Signaling
**Deliverables**
- Supabase JWT verification & auth dependency + user profile provisioning.
- Redis service layer (presence registry, atomic single-use pairing code & QR token store, rate limiter, Pub/Sub signaling bus).
- REST endpoints (`/api/v1/devices/*`, `/api/v1/sessions/*`, `/api/v1/transfers/*`, `/api/v1/uploads/*`, `/api/v1/shares/*`, `/health`).
- Authenticated WebSocket `/ws/signaling` supporting presence, pairing approval, SDP/ICE trickle, heartbeat, and cross-instance routing.
- S3-compatible presigned multipart upload/download service + automatic expiration cleanup worker.
- OpenAPI documentation (`docs/API.md`).

**Verification Gate**
- `pytest` suite with mocked/containerized Redis & S3 verifying auth enforcement, replay protection on pairing codes/QR tokens, rate limiting, REST CRUD, multipart presigned URL flow, and multi-client WebSocket SDP/ICE signaling.

---

## Phase 3: Web Client & Working Browser-to-Browser P2P + Cloud Fallback
**Deliverables**
- `packages/api-client` wired to FastAPI REST & WebSocket signaling.
- `apps/web` implementing all 15 required screens:
  1. Landing Page
  2. Authentication
  3. Dashboard (devices, quick send/receive, drag-and-drop, recent activity, active transfers, stats)
  4. Device Discovery
  5. QR Pairing (QR generator + camera/token entry + receiver approval modal)
  6. Send Files
  7. Receive Files
  8. Active Transfers (file metadata, progress, speed, ETA, P2P/TURN/Cloud badge, pause/resume/cancel)
  9. Transfer History
  10. Temporary Sharing (expiring links, revocation, optional client-side AES-256-GCM E2EE)
  11. Device Management
  12. Storage Management
  13. User Profile
  14. Settings (chunk size, max in-flight, auto-fallback policy)
  15. Privacy and Security
- Real WebRTC browser-to-browser file transfer with automatic P2P → TURN → consented Cloud fallback, resume after disconnect, and streaming file reads/writes.

**Verification Gate**
- TypeScript `tsc --noEmit` & production Vite build pass.
- Playwright E2E tests transferring real files between two browser contexts (including pause/resume, disconnect recovery, invalid pairing codes, expired share links, and cloud fallback).

---

## Phase 4: Windows Desktop Client (Tauri 2 + Rust)
**Deliverables**
- Rust backend commands for scoped native file selection/saving, streaming chunk reads/writes (never exposing raw arbitrary FS to JS), system tray, native notifications, and launch-on-startup toggle (off by default).
- Strict Tauri 2 capability definitions.
- Shared React frontend integrated with Tauri IPC bridge for native file I/O and drag-and-drop.

**Verification Gate**
- Rust `cargo test` & `cargo check` (if toolchain present in CI/target machine) + TypeScript checks and desktop-to-browser transfer verification.

---

## Phase 5: Native Android Client (Kotlin + Jetpack Compose)
**Deliverables**
- Jetpack Compose UI matching DropLink design tokens across all core flows (Auth, Dashboard, Discovery, QR Scanner, Send/Receive, Active Transfers, History, Shares, Settings/Security).
- `org.webrtc` PeerConnection + DataChannel client implementing `TRANSFER_PROTOCOL.md` v1.
- Storage Access Framework integration (`ContentResolver` streaming), Share Sheet (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`), `ForegroundService` with live notification progress, `WorkManager` retry/cleanup.

**Verification Gate**
- Kotlin unit tests (protocol framing, chunk manager, resume state) and Gradle build/lint checks (`./gradlew testDebugUnitTest`).

---

## Phase 6: Cross-Platform Integration, Benchmarks & Deployment
**Deliverables**
- Cross-client integration matrix verification (Browser ↔ Browser, Browser ↔ Desktop, Browser ↔ Android, Desktop ↔ Android), TURN relay tests, large-file memory/throughput benchmarks (`scripts/benchmark_transfer.ts`).
- `docs/DEPLOYMENT.md`, Vercel config, Google Cloud Run Dockerfile/manifest, coturn config, S3 CORS/lifecycle configs, and GitHub Actions CI/CD workflows.

**Verification Gate**
- Full monorepo CI green (`lint`, `typecheck`, `unit`, `integration`, `e2e`) and deployment readiness audit.
