# DropLink Backend API & Signaling Reference

Base URL: `https://api.droplink.example.com` (Dev: `http://localhost:8000`)  
WebSocket URL: `wss://api.droplink.example.com/ws/signaling` (Dev: `ws://localhost:8000/ws/signaling`)

All `/api/v1/*` routes (except `GET /api/v1/shares/{raw_token}`) require a valid Supabase JWT:
`Authorization: Bearer <supabase-access-token>`.

---

## System & Networking

- `GET /health` — Health check returning service status and environment.
- `GET /api/v1/ice-servers` — Returns STUN URLs and ephemeral HMAC-SHA1 TURN credentials.

## Devices

- `POST /api/v1/devices/register` — Register or update a device (`web`, `windows`, `android`) by `device_fingerprint`.
- `GET /api/v1/devices` — List active devices belonging to the authenticated user with real-time Redis presence (`online`).
- `DELETE /api/v1/devices/{device_id}` — Revoke device and mark it offline.

## Pairing Sessions

- `POST /api/v1/sessions` — Create a pairing session returning a short-lived 8-char `pairing_code` and single-use `qr_token`.
- `POST /api/v1/sessions/join` — Atomically consume a `pairing_code` or `qr_token` (anti-replay) and transition session to `pending_approval`.
- `POST /api/v1/sessions/{session_id}/approve` — Creator approves (`paired`) or rejects (`closed`) the pairing request.
- `GET /api/v1/sessions/{session_id}` — Inspect session status (participants only).
- `DELETE /api/v1/sessions/{session_id}` — Close session.

## Transfers

- `POST /api/v1/transfers` — Create a transfer record (`p2p`, `turn`, or consented `cloud`).
- `GET /api/v1/transfers` — List transfers where the user is sender or receiver.
- `PATCH /api/v1/transfers/{transfer_id}` — Update transfer status, acknowledged bytes, or error diagnostics.

## Cloud Multipart Uploads (No Server Byte Routing)

- `POST /api/v1/uploads/initiate` — Requires `consent_granted: true`. Initiates S3 multipart upload and returns presigned part URLs.
- `POST /api/v1/uploads/{transfer_id}/complete` — Completes S3 multipart upload with part ETags and file SHA-256, returning a presigned download URL.
- `POST /api/v1/uploads/{transfer_id}/download` — Generates a fresh short-lived presigned download URL.

## Temporary Share Links

- `POST /api/v1/shares` — Create an expiring, optionally download-limited share link for a cloud transfer.
- `GET /api/v1/shares` — List share links owned by the authenticated user.
- `GET /api/v1/shares/{raw_token}` — Publicly resolve an active, unexpired share link and return a short-lived presigned download URL.
- `DELETE /api/v1/shares/{share_id}` — Revoke a share link immediately.

## WebSocket Signaling (`/ws/signaling`)

Query parameters: `token=<jwt>&device_id=<uuid>`

- Enforces JWT validity and device ownership at handshake.
- Tracks online status in Redis (`presence:device:{device_id}`).
- Routes `sdp_offer`, `sdp_answer`, `ice_candidate`, and `transfer_control` across backend instances via Redis Pub/Sub only after session membership and `paired` approval are verified.
- Refreshes presence TTL on `heartbeat` -> `heartbeat_ack`.
