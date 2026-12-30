# DropLink Security Architecture & Threat Model

## 1. Security Posture

DropLink is engineered with security as a foundational invariant:
- **Zero persistent credentials in QR codes or client bundles**.
- **Strict authorization on every REST endpoint, WebSocket message, S3 presigned operation, and database row**.
- **Honest cryptographic boundaries**: Clear distinction between transport encryption (TLS + DTLS), standard server-accessible cloud fallback, and optional client-side end-to-end encrypted (E2EE) cloud sharing.

---

## 2. Authentication & Device Identity

1. **User Authentication**:
   - Powered by **Supabase Auth** (JWT signed by Supabase project secret/JWKS).
   - FastAPI verifies the Bearer JWT signature, `exp`, `aud`, and `sub` on every authenticated API route.
2. **Device Registration & Ownership**:
   - Each client registers a device record (`id`, `user_id`, `device_name`, `platform`, `public_fingerprint`, `last_seen_at`).
   - Devices cannot impersonate other users' device IDs; FastAPI enforces `device.user_id == auth.user_id` and checks `blocked_devices` before creating or joining sessions.
3. **WebSocket Authentication**:
   - WebSocket connections require a valid Supabase JWT (or short-lived single-use WS ticket issued over HTTPS) verified at connection upgrade before subscribing to Redis presence/signaling channels.

---

## 3. Secure Device Pairing & Anti-Replay

1. **Short-Lived Single-Use Invitations**:
   - QR codes encode ONLY a short-lived invitation URL/token (e.g., `https://droplink.app/pair?t=<opaque-256-bit-token>`), **never** user refresh tokens, session JWTs, or S3 keys.
   - Pairing codes (e.g., 8-character Crockford Base32) and QR tokens expire after **5 minutes** (configurable up to 10 minutes) in Redis.
   - Consumption uses an atomic Redis `GETDEL` / Lua check-and-delete so an invitation cannot be replayed by an attacker after use.
2. **Explicit Receiver Approval**:
   - Joining a pairing session places the session into `pending_approval` state.
   - The target device displays the requester's verified device name, platform, and session fingerprint, and must explicitly approve before SDP/ICE exchange begins.
3. **Session Membership Validation**:
   - FastAPI WebSocket broker verifies that both sender and receiver are registered members of `transfer_sessions` before forwarding any `sdp_offer`, `sdp_answer`, or `ice_candidate`.

---

## 4. Transport & File Transfer Security

1. **Control Plane**: HTTPS / WSS (TLS 1.2/1.3) enforced in production.
2. **P2P Data Plane**: WebRTC mandates **DTLS 1.2+** encryption and **SCTP** integrity on all `RTCDataChannel` traffic. TURN traffic over `turns:` uses TLS to `coturn` with time-limited HMAC-SHA1 TURN REST credentials (`use-auth-secret`) generated per session by FastAPI.
3. **Input & Metadata Validation**:
   - Filenames are sanitized against path traversal (`../`, `..\\`, absolute paths, NUL bytes, Windows reserved names like `CON`/`PRN`).
   - Chunk bounds, total file size, and per-user/per-transfer size quotas are enforced independently by both backend metadata creation and receiver `ChunkManager`.
   - Full-file **SHA-256** verification is mandatory before marking any transfer `completed`.

---

## 5. Cloud Storage Encryption & Honest Trust Boundaries

### Mode A: Standard Cloud Fallback (Server-Readable Metadata + S3 SSE)
- Used when users opt into standard cloud fallback or temporary share links without client-side key derivation.
- **What is protected**: Data in transit via HTTPS; data at rest via S3 server-side encryption (SSE-S3 / SSE-KMS); access restricted via short-lived presigned URLs (default 15 minutes for upload parts, 10 minutes for download).
- **What the server/storage provider can access**: S3 storage provider holds encryption keys; FastAPI has metadata (`filename`, `size`, `sha256`, `object_key`). **DropLink never claims E2EE for Mode A.**

### Mode B: End-to-End Encrypted Cloud Sharing (Optional `e2ee: true`)
- **Client-Side Encryption**: Sender generates a fresh 256-bit AES key in-memory via Web Crypto / Rust `aes-gcm` / Android `javax.crypto` (`AES/GCM/NoPadding`).
- **Chunk Encryption**: Each part/chunk is encrypted with a unique 96-bit IV (`IV || ciphertext || 128-bit GCM auth tag`) before upload to S3.
- **Key Delivery**:
  - For **Paired Devices**: Key is wrapped or transmitted directly over an authenticated DTLS WebRTC channel or ephemeral ECDH key exchange (P-256) between devices.
  - For **Temporary Share Links**: Key is placed in the URL **fragment** (`#k=<base64url-key>`), which browsers never transmit to HTTP servers in `GET` requests.
- **What the server can access in Mode B**: Metadata (`size`, `object_key`, `expires_at`, encrypted manifest flag). The server **cannot** decrypt file contents because it never receives the AES-256-GCM key or URL fragment.

---

## 6. Database, Storage & Abuse Controls

- **PostgreSQL Row Level Security (RLS)**: Enabled on every table (`profiles`, `devices`, `transfer_sessions`, `transfers`, `transfer_chunks`, `shared_links`, `transfer_history`, `blocked_devices`). Service-role credentials remain strictly server-side.
- **No Binary Content in PostgreSQL**: Only metadata, chunk manifests/counts, and hashes are stored.
- **Rate Limiting**: Redis-backed rate limits on pairing creation/join attempts (brute-force protection against pairing codes), share link accesses, and upload initiation.
- **Automatic Expiration**: S3 lifecycle policies + backend worker purge expired cloud objects, incomplete multipart uploads (24h abort rule), expired `shared_links`, and stale `transfer_sessions`.
- **Privacy-Conscious Logging**: Structured JSON logs omit JWTs, pairing tokens, share URL fragments, TURN secrets, and raw user filenames in error/debug traces where not needed.
