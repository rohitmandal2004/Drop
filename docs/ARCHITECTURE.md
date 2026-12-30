# DropLink Architecture

> **One network. Every device. Share without limits.**

## 1. System Overview

DropLink is a cross-platform file-sharing ecosystem connecting **Web browsers** (React 19), **Windows desktop** (Tauri 2 + Rust), and **Android smartphones** (Kotlin + Jetpack Compose) over a unified signaling, transfer, and optional encrypted cloud fallback architecture.

### High-Level Topology

```
+-------------------+       +-------------------+       +-------------------+
|   Web Client      |       |  Desktop Client   |       |  Android Client   |
| React 19 + WebRTC |       |  Tauri 2 + Rust   |       | Kotlin + Compose  |
+---------+---------+       +---------+---------+       +---------+---------+
          |                           |                           |
          |  HTTPS (REST) + WSS (Signaling)                       |
          +---------------------------+---------------------------+
                                      |
                                      v
                        +---------------------------+
                        |   FastAPI Control Plane   |
                        |  (Cloud Run, Stateless)   |
                        +------+-------------+------+
                               |             |
              +----------------+             +----------------+
              v                                               v
+---------------------------+                   +---------------------------+
|           Redis           |                   |   Supabase PostgreSQL     |
| Presence, Sessions, PubSub|                   | Auth, Metadata, RLS, Logs |
+---------------------------+                   +---------------------------+

Data Plane (Large File Bytes NEVER Traverse FastAPI):
  1. Direct P2P:       Client A <====== WebRTC DataChannel (DTLS/SCTP) ======> Client B
  2. Relayed P2P:      Client A <==> coturn (TURN/TURNS) <===================> Client B
  3. Cloud Fallback:   Client A == Presigned Multipart PUT ==> S3 Storage == Presigned GET ==> Client B
```

## 2. Core Architectural Principles

1. **Zero Server-Side Byte Routing**: Large file payloads never pass through FastAPI. All file bytes travel either directly over WebRTC DataChannels (DTLS-encrypted), via a coturn TURN relay when NAT traversal fails, or directly between clients and S3-compatible object storage using short-lived presigned URLs.
2. **Stateless, Horizontally Scalable Control Plane**: FastAPI instances hold no authoritative in-memory session or presence state. All active WebSocket device presence, pairing tokens, session membership, and cross-instance pub/sub fan-out live in Redis.
3. **Explicit Transport Selection & User Consent**:
   - Tier 1: Direct P2P (`host` / `srflx` ICE candidates via STUN).
   - Tier 2: Relayed P2P (`relay` ICE candidates via coturn TURN/TURNS).
   - Tier 3: Cloud Fallback (S3 multipart presigned upload/download), offered only when P2P is unavailable or unsuitable, and never invoked silently without user consent and clear disclosure.
4. **Bounded-Memory Streaming**: Multi-GB files are never buffered entirely into RAM. Files are streamed in configurable chunks (default `256 KiB`, max `8` in-flight unacknowledged chunks) with backpressure control (`bufferedAmountLowThreshold` on WebRTC, bounded channels in Rust/Kotlin).
5. **Defense in Depth**: Supabase Auth JWT validation on REST and WebSocket upgrade, single-use short-lived pairing invitations (anti-replay via Redis atomic consumption), Row Level Security (RLS) on all database tables, strict chunk boundary/quota validation, and optional client-side AES-256-GCM encryption for cloud transfers.

## 3. Monorepo Layout

```text
droplink/
├── apps/
│   ├── web/                  # React 19, Vite, TypeScript, Tailwind CSS, Zustand, TanStack Query
│   ├── desktop/              # Tauri 2 (Rust backend + shared React/TS frontend)
│   └── android/              # Native Kotlin + Jetpack Compose + WebRTC + SAF + ForegroundService
├── backend/                  # Python FastAPI signaling, auth, presigned URLs, Redis workers
│   ├── app/
│   │   ├── api/              # Versioned REST routers (/api/v1/...)
│   │   ├── core/             # Config, security, logging, rate limiting, Redis/Supabase clients
│   │   ├── models/           # Domain & ORM representations
│   │   ├── schemas/          # Pydantic v2 request/response contracts
│   │   ├── services/         # Device, session, transfer, S3 upload, share link services
│   │   ├── signaling/        # Authenticated WebSocket gateway & Redis Pub/Sub broker
│   │   └── workers/          # Expired sessions/shares/multipart cleanup tasks
│   └── tests/                # Pytest unit, API, and WebSocket signaling tests
├── packages/
│   ├── shared-types/         # Canonical TS types (devices, sessions, transfers, errors)
│   ├── transfer-protocol/    # Typed WebRTC frame codec, TransferManager, ChunkManager, IntegrityVerifier
│   ├── api-client/           # Typed REST & WebSocket signaling client
│   ├── design-system/        # DropLink dark-charcoal/lime tokens & shared UI primitives
│   └── validation/           # Zod schemas & file/metadata sanitization rules
├── infrastructure/
│   ├── supabase/             # SQL migrations with RLS, indexes, functions
│   ├── redis/                # Redis configuration for presence/pubsub/rate-limiting
│   ├── turn/                 # coturn configuration template (STUN/TURN/TURNS)
│   ├── storage/              # S3 CORS and automatic lifecycle expiration rules
│   └── deployment/           # Vercel, Cloud Run, Docker Compose dev stack
├── docs/                     # Architecture, Protocol, Security, API, Deployment, Plan
├── scripts/                  # Dev orchestration, benchmark, migration helpers
└── .github/workflows/        # CI/CD pipelines (lint, test, build, release)
```

## 4. Client Architectures

### 4.1 Web Client (`apps/web`)
- **UI & State**: React 19, Vite, TypeScript, Tailwind CSS, Framer Motion, Zustand (ephemeral transfer/session state), TanStack Query (server metadata/history), React Router.
- **Networking**: Native browser `RTCPeerConnection` + `RTCDataChannel` (`ordered: true`), WebSocket signaling client with heartbeat and exponential backoff reconnect.
- **File I/O**: `File.slice()` streaming reads on send; File System Access API (`showSaveFilePicker`) with OPFS/Blob fallback on receive, never holding multi-GB buffers in JS heap.
- **Crypto**: Web Crypto API (`crypto.subtle`) for incremental SHA-256 verification and optional AES-256-GCM cloud chunk encryption.

### 4.2 Windows Desktop Client (`apps/desktop`)
- **Shell & Security**: Tauri 2 with strict capability manifests (`src-tauri/capabilities/`). Frontend JS has zero unrestricted filesystem access; all disk paths are authorized via native dialog selection or configured download directory inside Rust commands.
- **Native Capabilities**: System tray integration with active transfer status, native Windows toast notifications, drag-and-drop file ingestion, optional launch-on-startup (disabled by default).
- **Large File Handling**: Rust streams chunks between disk and WebRTC/S3 or exposes scoped chunked IPC handles so multi-GB files do not saturate WebView memory.

### 4.3 Android Client (`apps/android`)
- **UI**: Kotlin + Jetpack Compose implementing the exact DropLink charcoal/lime design system.
- **Storage**: Storage Access Framework (`ACTION_OPEN_DOCUMENT`, `ACTION_CREATE_DOCUMENT`, `ACTION_OPEN_DOCUMENT_TREE`) + `DocumentFile` / `ContentResolver` streams; full scoped-storage compliance across Android API levels.
- **Background Execution**: Dedicated `ForegroundService` (`dataSync` type) with persistent progress notification during active transfers, plus `WorkManager` for deferred cleanup/retry scheduling when network recovers.
- **Pairing & Share Sheet**: CameraX + ML Kit / ZXing QR scanner, plus `ACTION_SEND` / `ACTION_SEND_MULTIPLE` intent filters for direct system share sheet integration.
- **WebRTC**: Official WebRTC Android library (`org.webrtc`) sharing the exact binary/JSON framing defined in `TRANSFER_PROTOCOL.md`.

## 5. Backend & Data Architecture

### 5.1 FastAPI Control Plane (`backend/app`)
- **REST API (`/api/v1`)**:
  - `devices`: register, list, revoke/delete.
  - `sessions`: create pairing session (short code + QR token), join with approval flow, inspect, terminate.
  - `transfers`: create transfer record, list history/active, update state (`paused`, `resumed`, `cancelled`, `completed`, `failed`).
  - `uploads`: initiate S3 multipart upload (returns presigned part URLs), complete multipart upload (verifies ETag/part list), generate short-lived presigned download URL.
  - `shares`: create temporary shareable link (expiration, download limit, optional E2EE key hint), revoke link.
- **WebSocket Signaling (`/ws/signaling`)**:
  - Authenticated via short-lived ticket or Supabase JWT during handshake.
  - Handles device presence heartbeats, pairing approval prompts, SDP offer/answer forwarding, ICE candidate trickle, and transfer coordination control messages.
  - Uses Redis Pub/Sub (`session:{id}`, `device:{id}`) so any backend replica can route signaling messages across instances.

### 5.2 Database (Supabase PostgreSQL)
- Tables: `profiles`, `devices`, `transfer_sessions`, `transfers`, `transfer_chunks`, `shared_links`, `transfer_history`, `blocked_devices`.
- Every table uses UUID primary keys, strict foreign keys, `timestamptz` audit columns, explicit expiration timestamps where applicable, and Row Level Security policies restricting rows to owning/participating authenticated users.

### 5.3 Redis State Model
- `presence:device:{device_id}` (TTL hash): online status, socket node ID, last heartbeat.
- `pairing:code:{code}` (TTL string/hash): single-use short pairing code mapped to `session_id` + nonce, atomically consumed via `GETDEL` / Lua script to prevent replay attacks.
- `pairing:qr:{token_jti}` (TTL): single-use QR invitation token state.
- `ratelimit:{scope}:{key}`: sliding-window counters for pairing attempts, share creation, and auth endpoints.

## 6. Design System Consistency

All three clients share the exact visual language:
- **Canvas & Surfaces**: `#101210` (Background), `#191D19` (Secondary), `#202520` (Cards), `#303730` (1px crisp borders).
- **Accents & Status**: `#B8F36B` (Lime primary action/focus), `#75D69A` (Success), `#FF7474` (Error).
- **Typography**: `#F4F6F0` primary text, `#92998F` muted metadata, tabular numerals (`tabular-nums`) for speeds, byte counts, and ETAs.
- **Aesthetic**: High-craft dark desktop utility—zero flashy gradients, subtle border elevation, immediate clarity of transport mode (`P2P`, `TURN`, `Cloud`), and crisp real-time telemetry.
