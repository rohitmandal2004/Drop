export const PROTOCOL_VERSION = 1 as const;
export const FRAME_MAGIC_0 = 0x44; // 'D'
export const FRAME_MAGIC_1 = 0x4c; // 'L'
export const FRAME_HEADER_BYTES = 16;
export const CHUNK_SUBHEADER_BYTES = 64;

export const DEFAULT_CHUNK_SIZE = 256 * 1024; // 256 KiB
export const MIN_CHUNK_SIZE = 16 * 1024; // 16 KiB (universally safe for Safari/Firefox/Chrome SCTP)
export const MAX_CHUNK_SIZE = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_IN_FLIGHT = 8;
export const MAX_IN_FLIGHT_LIMIT = 32;
export const MAX_CONTROL_FRAME_BYTES = 64 * 1024; // 64 KiB
export const DATA_CHANNEL_LABEL = "droplink-transfer-v1";
