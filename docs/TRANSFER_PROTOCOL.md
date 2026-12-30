# DropLink Transfer Protocol Specification (v1)

## 1. Design Goals

- **Platform-agnostic**: Identical wire semantics across Browser (`RTCDataChannel`), Windows Desktop (Tauri/WebRTC), and Android (`org.webrtc`).
- **Zero trust on incoming metadata**: Every frame, chunk offset, byte length, and checksum is validated against the authorized transfer manifest and session quotas.
- **Bounded memory**: Streaming chunk pipeline (`default 256 KiB`, `max 8` in-flight unacknowledged chunks) with explicit backpressure and resumable chunk bitmaps.
- **Reliable ordered delivery**: WebRTC `RTCDataChannel` configured with `ordered: true` (reliable SCTP delivery). Application-level `chunk_ack` provides end-to-end disk-flush confirmation for crash/disconnect resume.

---

## 2. Protocol Constants & Defaults

| Parameter | Default | Configurable Range | Notes |
|---|---|---|---|
| `PROTOCOL_VERSION` | `1` | `1` | Rejected if unsupported |
| `DEFAULT_CHUNK_SIZE` | `262144` (256 KiB) | `65536` – `1048576` (64 KiB – 1 MiB) | Negotiated in `transfer_init` |
| `MAX_IN_FLIGHT_CHUNKS` | `8` | `1` – `32` | Sliding window per transfer |
| `MAX_CONTROL_FRAME_BYTES` | `65536` (64 KiB) | Fixed | Prevents JSON memory exhaustion |
| `MAX_FILENAME_LENGTH` | `255` | Fixed | Sanitized, no path separators |
| `DATA_CHANNEL_LABEL` | `droplink-transfer-v1` | Fixed | Ordered, reliable |

---

## 3. Wire Framing Format

All messages on the WebRTC `RTCDataChannel` use **binary `ArrayBuffer` frames** with a compact 16-byte header so both binary chunks and JSON control envelopes share one ordered channel without head-of-line ambiguity or base64 overhead.

### 3.1 Frame Envelope

```text
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|   Magic ("DL" = 0x44, 0x4C)   |  Version (1)  |  MsgType (u8) |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                      PayloadLength (u32 BE)                   |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                      Flags / Reserved (u32 BE)                |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                      Sequence / HeaderCRC32 (u32 BE)          |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                                                               |
|                  Payload (PayloadLength bytes)                |
|                                                               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

- **Magic**: `0x44 0x4C` (`"DL"`). Any frame failing magic check closes the channel immediately.
- **Version**: `0x01`.
- **MsgType**:
  - `0x01` `transfer_init` (JSON)
  - `0x02` `file_metadata` (JSON)
  - `0x03` `chunk` (Binary header + raw chunk bytes)
  - `0x04` `chunk_ack` (JSON)
  - `0x05` `transfer_pause` (JSON)
  - `0x06` `transfer_resume` (JSON)
  - `0x07` `transfer_cancel` (JSON)
  - `0x08` `transfer_complete` (JSON)
  - `0x09` `transfer_error` (JSON)
  - `0x0A` `integrity_check` (JSON)

### 3.2 Binary `chunk` (`0x03`) Payload Layout

To avoid JSON parsing overhead for 256 KiB binary payloads, `chunk` uses a fixed 64-byte binary sub-header followed immediately by raw file bytes:

```text
Bytes  0..15 : transfer_id (16-byte UUID raw bytes)
Bytes 16..31 : file_id (16-byte UUID raw bytes)
Bytes 32..35 : chunk_index (uint32 BE)
Bytes 36..43 : byte_offset (uint64 BE)
Bytes 44..47 : chunk_length (uint32 BE)
Bytes 48..51 : chunk_crc32 (uint32 BE, IEEE CRC32 of raw chunk bytes)
Bytes 52..63 : reserved (zeroes)
Bytes 64..   : raw chunk bytes (exactly chunk_length bytes)
```

---

## 4. Control Message Schemas (JSON UTF-8)

Every JSON control message includes:
```json
{
  "version": 1,
  "type": "<message_type>",
  "transferId": "uuid-v4",
  "timestamp": "2026-12-30T00:00:00.000Z"
}
```

### 4.1 `transfer_init` (`0x01`)
Sent by sender to initiate or resume a multi-file transfer.
```json
{
  "version": 1,
  "type": "transfer_init",
  "transferId": "uuid",
  "sessionId": "uuid",
  "senderDeviceId": "uuid",
  "receiverDeviceId": "uuid",
  "chunkSize": 262144,
  "maxInFlight": 8,
  "totalFiles": 2,
  "totalBytes": 104857600,
  "resumeFromManifest": false,
  "timestamp": "..."
}
```
Receiver validates `sessionId`, `senderDeviceId`, `chunkSize` bounds (`65536..1048576`), `maxInFlight` (`1..32`), and `totalBytes` against user/system quota before accepting.

### 4.2 `file_metadata` (`0x02`)
Sent once per file before its chunks.
```json
{
  "version": 1,
  "type": "file_metadata",
  "transferId": "uuid",
  "fileId": "uuid",
  "fileIndex": 0,
  "name": "report.pdf",
  "mimeType": "application/pdf",
  "sizeBytes": 52428800,
  "totalChunks": 200,
  "sha256": "optional-or-verified-at-end",
  "timestamp": "..."
}
```
Receiver sanitizes `name` (strips directory traversal `..`, `/`, `\`, control chars, NUL bytes) and verifies `totalChunks === Math.ceil(sizeBytes / chunkSize)` (with `totalChunks = 0` or `1` handled explicitly for zero-byte files).

### 4.3 `chunk_ack` (`0x04`)
Sent by receiver after verifying `chunk_crc32`, bounds, and persisting the chunk to disk/storage buffer. Supports single or batched contiguous acknowledgment.
```json
{
  "version": 1,
  "type": "chunk_ack",
  "transferId": "uuid",
  "fileId": "uuid",
  "ackedChunkIndex": 42,
  "contiguousUpToIndex": 42,
  "bytesReceived": 11272192,
  "timestamp": "..."
}
```

### 4.4 `transfer_pause` (`0x05`) & `transfer_resume` (`0x06`)
```json
{
  "version": 1,
  "type": "transfer_pause",
  "transferId": "uuid",
  "reason": "user_requested",
  "timestamp": "..."
}
```
```json
{
  "version": 1,
  "type": "transfer_resume",
  "transferId": "uuid",
  "fileId": "uuid",
  "highestContiguousChunk": 42,
  "missingChunks": [44, 47],
  "timestamp": "..."
}
```
Upon reconnection or resume, the receiver sends its **Resume Manifest** (`highestContiguousChunk` + sparse `missingChunks` list). The sender validates all indices against `[0, totalChunks - 1]` and streams only unacknowledged chunks.

### 4.5 `transfer_cancel` (`0x07`)
```json
{
  "version": 1,
  "type": "transfer_cancel",
  "transferId": "uuid",
  "reason": "cancelled_by_receiver",
  "timestamp": "..."
}
```

### 4.6 `integrity_check` (`0x0A`)
Exchanged after all chunks of a file are transmitted so both peers verify full-file SHA-256 without pre-reading multi-GB files twice before transfer starts.
```json
{
  "version": 1,
  "type": "integrity_check",
  "transferId": "uuid",
  "fileId": "uuid",
  "sha256": "hex-64-chars",
  "verified": true,
  "timestamp": "..."
}
```
- Sender computes streaming SHA-256 as chunks are read and sends `integrity_check` (`verified: null` / omitted or `false` as declaration).
- Receiver computes streaming SHA-256 over written chunks, compares with sender's digest, and replies with `integrity_check` (`verified: true | false`).

### 4.7 `transfer_complete` (`0x08`) & `transfer_error` (`0x09`)
```json
{
  "version": 1,
  "type": "transfer_complete",
  "transferId": "uuid",
  "totalBytes": 104857600,
  "elapsedMs": 12450,
  "timestamp": "..."
}
```
```json
{
  "version": 1,
  "type": "transfer_error",
  "transferId": "uuid",
  "code": "CHUNK_BOUNDARY_EXCEEDED",
  "message": "Chunk offset exceeds declared file size",
  "recoverable": false,
  "timestamp": "..."
}
```

---

## 5. Security & Validation Rules (Never Trust Incoming Metadata)

1. **Boundary Enforcement**: For chunk `i`:
   - `0 <= chunk_index < totalChunks`
   - `byte_offset === chunk_index * chunkSize`
   - `chunk_length === (i === totalChunks - 1 ? sizeBytes - byte_offset : chunkSize)`
   - `byte_offset + chunk_length <= sizeBytes`
   - Total bytes written across transfer must never exceed `totalBytes` declared in `transfer_init` nor platform/user quota.
2. **Duplicate / Replay Handling**: If `chunk_index` is already marked persisted in the receiver's chunk bitmap, discard the duplicate payload without double-counting progress bytes and re-emit `chunk_ack` only up to safe rate limits.
3. **Backpressure**: Sender pauses feeding `RTCDataChannel.send()` whenever `inFlight.size >= maxInFlight` OR `channel.bufferedAmount > maxInFlight * chunkSize`.

---

## 6. Cloud Fallback Protocol Alignment

When P2P (direct or TURN) fails or is declined/unsuitable and the user **explicitly consents** to cloud fallback:
1. Sender requests `/api/v1/uploads/initiate` with file metadata (`name`, `sizeBytes`, `mimeType`, `partSize`, optional `encrypted: true`).
2. If **E2EE Cloud Mode** is enabled by user:
   - Client generates a random 256-bit DEK (`CryptoKey` / raw bytes) and encrypts each part/chunk locally with `AES-256-GCM` (unique 96-bit IV per chunk prepended to ciphertext).
   - The raw DEK is **never** sent to FastAPI or stored in PostgreSQL; it is appended in the URL fragment (`#k=<base64url>`) of the share link or sent directly over an authenticated peer message.
3. Client uploads parts directly to S3 via presigned URLs, records ETags, and calls `/api/v1/uploads/{id}/complete`.
4. Receiver downloads directly from S3 via `/api/v1/uploads/{id}/download` presigned URL and verifies SHA-256 (decrypting locally if E2EE).
