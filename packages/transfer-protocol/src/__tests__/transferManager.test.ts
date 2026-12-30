import { describe, expect, it } from "vitest";
import {
  CloudTransport,
  TransferManager,
  type ChunkSink,
  type ChunkSource,
  type CloudApiAdapter,
  type DataChannelLike,
} from "../index.js";

function createPairedMockChannels(): [DataChannelLike, DataChannelLike] {
  const createHalf = (): DataChannelLike => ({
    readyState: "open",
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    binaryType: "arraybuffer",
    send: () => {},
    close: () => {},
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    onbufferedamountlow: null,
  });

  const a = createHalf();
  const b = createHalf();

  a.send = (data) => {
    queueMicrotask(() => {
      const copy = data instanceof Uint8Array ? data.slice() : data.slice(0);
      b.onmessage?.({ data: copy });
    });
  };
  b.send = (data) => {
    queueMicrotask(() => {
      const copy = data instanceof Uint8Array ? data.slice() : data.slice(0);
      a.onmessage?.({ data: copy });
    });
  };

  return [a, b];
}

function makeMemorySource(fileId: string, name: string, sizeBytes: number): {
  source: ChunkSource;
  bytes: Uint8Array;
} {
  const bytes = new Uint8Array(sizeBytes);
  for (let i = 0; i < sizeBytes; i++) {
    bytes[i] = (i * 13 + 7) & 0xff;
  }
  return {
    bytes,
    source: {
      fileId,
      name,
      mimeType: "application/octet-stream",
      sizeBytes,
      readSlice: async (offset, length) => bytes.slice(offset, offset + length),
    },
  };
}

describe("TransferManager P2P end-to-end", () => {
  it("transfers multi-file multi-chunk payloads with SHA-256 verification", async () => {
    const [senderCh, receiverCh] = createPairedMockChannels();
    const senderMgr = new TransferManager({ chunkSize: 64 * 1024, maxInFlight: 8 });
    const receiverMgr = new TransferManager({ chunkSize: 64 * 1024, maxInFlight: 8 });

    const file1 = makeMemorySource("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "archive.bin", 300_000);
    const file2 = makeMemorySource("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "notes.txt", 45_123);

    const receivedBuffers = new Map<string, Uint8Array>();
    const finalizedFlags = new Map<string, boolean>();

    receiverMgr.attachP2PReceiver({
      channel: receiverCh,
      onApproveTransfer: async () => true,
      createFileSink: async ({ fileId, sizeBytes }): Promise<ChunkSink> => {
        const buf = new Uint8Array(sizeBytes);
        receivedBuffers.set(fileId, buf);
        return {
          writeChunk: async (offset, data) => {
            buf.set(data, offset);
          },
          finalize: async (verified) => {
            finalizedFlags.set(fileId, verified);
          },
        };
      },
    });

    await senderMgr.startP2PSend({
      transferId: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      senderDeviceId: "33333333-3333-4333-8333-333333333333",
      receiverDeviceId: "44444444-4444-4444-8444-444444444444",
      channel: senderCh,
      files: [file1.source, file2.source],
    });

    expect(finalizedFlags.get(file1.source.fileId)).toBe(true);
    expect(finalizedFlags.get(file2.source.fileId)).toBe(true);
    expect(receivedBuffers.get(file1.source.fileId)).toEqual(file1.bytes);
    expect(receivedBuffers.get(file2.source.fileId)).toEqual(file2.bytes);

    const snap = senderMgr.getSnapshot("11111111-1111-4111-8111-111111111111");
    expect(snap?.status).toBe("completed");
    expect(snap?.progressPercent).toBe(100);
  });
});

describe("CloudTransport consent & E2EE", () => {
  it("refuses cloud upload without explicit user consent", async () => {
    const mockApi: CloudApiAdapter = {
      initiateMultipartUpload: async () => {
        throw new Error("Should not be called without consent");
      },
      completeMultipartUpload: async () => ({ downloadUrl: "" }),
      getPresignedDownloadUrl: async () => ({
        downloadUrl: "",
        fileName: "a",
        sizeBytes: 0,
        isE2ee: false,
      }),
    };

    const cloud = new CloudTransport(mockApi);
    const { source } = makeMemorySource("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "secret.pdf", 1024);

    await expect(
      cloud.uploadFile({
        source,
        consentGranted: false,
        encryptClientSide: true,
      })
    ).rejects.toThrow(/explicit user consent/i);
  });

  it("uploads and downloads E2EE encrypted parts with SHA-256 verification", async () => {
    const storedObjects = new Map<string, Uint8Array>();
    let savedSha256 = "";

    const mockApi: CloudApiAdapter = {
      initiateMultipartUpload: async () => ({
        transferId: "t-1",
        uploadId: "u-1",
        objectKey: "transfers/t-1/secret.bin",
        partSizeBytes: 1024,
        parts: [{ partNumber: 1, presignedUrl: "https://s3.mock/part-1" }],
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
      completeMultipartUpload: async ({ sha256 }) => {
        savedSha256 = sha256;
        return { downloadUrl: "https://s3.mock/download" };
      },
      getPresignedDownloadUrl: async () => ({
        downloadUrl: "https://s3.mock/download",
        fileName: "secret.bin",
        sizeBytes: 512,
        isE2ee: true,
        sha256: savedSha256,
      }),
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "PUT") {
        const buf = new Uint8Array(init.body as ArrayBuffer);
        storedObjects.set("object", buf);
        return new Response(null, { status: 200, headers: { ETag: '"etag-1"' } });
      }
      if (url.includes("download")) {
        const obj = storedObjects.get("object")!;
        return new Response(
          obj.buffer.slice(obj.byteOffset, obj.byteOffset + obj.byteLength) as ArrayBuffer,
          { status: 200 }
        );
      }
      return new Response(null, { status: 404 });
    };

    const cloud = new CloudTransport(mockApi, mockFetch);
    const { source, bytes } = makeMemorySource(
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      "secret.bin",
      512
    );

    const uploadRes = await cloud.uploadFile({
      source,
      consentGranted: true,
      encryptClientSide: true,
    });
    expect(uploadRes.e2eeKeyBase64Url).toBeTruthy();
    // Ciphertext stored in S3 must differ from plaintext
    expect(storedObjects.get("object")).not.toEqual(bytes);

    let downloaded: Uint8Array = new Uint8Array(0);
    let wasVerified = false;
    await cloud.downloadFile({
      transferId: "t-1",
      ...(uploadRes.e2eeKeyBase64Url !== undefined
        ? { e2eeKeyBase64Url: uploadRes.e2eeKeyBase64Url }
        : {}),
      sink: {
        writeChunk: async (_offset, data) => {
          downloaded = data;
        },
        finalize: async (verified) => {
          wasVerified = verified;
        },
      },
    });

    expect(wasVerified).toBe(true);
    expect(downloaded).toEqual(bytes);
  });
});
