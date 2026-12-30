import { performance } from "node:perf_hooks";
import { TransferManager } from "../packages/transfer-protocol/dist/index.js";

function createPairedChannels() {
  const a = {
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
  };
  const b = { ...a };
  a.send = (data) => queueMicrotask(() => b.onmessage?.({ data: data.slice() }));
  b.send = (data) => queueMicrotask(() => a.onmessage?.({ data: data.slice() }));
  return [a, b];
}

async function runCase(chunkSize, maxInFlight, totalBytes) {
  const payload = new Uint8Array(totalBytes);
  for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;

  const [tx, rx] = createPairedChannels();
  const sender = new TransferManager({ chunkSize, maxInFlight });
  const receiver = new TransferManager({ chunkSize, maxInFlight });
  let verifiedResult = false;

  receiver.attachP2PReceiver({
    channel: rx,
    onApproveTransfer: async () => true,
    createFileSink: async () => ({
      writeChunk: async () => {},
      finalize: async (verified) => {
        verifiedResult = verified;
      },
    }),
  });

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();

  await sender.startP2PSend({
    transferId: "11111111-1111-4111-8111-111111111111",
    sessionId: "22222222-2222-4222-8222-222222222222",
    senderDeviceId: "33333333-3333-4333-8333-333333333333",
    receiverDeviceId: "44444444-4444-4444-8444-444444444444",
    channel: tx,
    files: [
      {
        fileId: "55555555-5555-4555-8555-555555555555",
        name: "benchmark.bin",
        mimeType: "application/octet-stream",
        sizeBytes: totalBytes,
        readSlice: async (offset, length) => payload.subarray(offset, offset + length),
      },
    ],
  });

  const elapsedSec = (performance.now() - t0) / 1000;
  const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
  const mbps = totalBytes / (1024 * 1024) / elapsedSec;

  return {
    chunkSizeKiB: chunkSize / 1024,
    maxInFlight,
    elapsedMs: Math.round(elapsedSec * 1000),
    throughputMiBs: Number(mbps.toFixed(2)),
    heapDeltaMiB: Number(heapDeltaMb.toFixed(2)),
    sha256Verified: verifiedResult,
  };
}

const sizeBytes = 4 * 1024 * 1024; // 4 MiB benchmark payload
const matrix = [
  [64 * 1024, 4],
  [256 * 1024, 8],
  [512 * 1024, 16],
];

const results = [];
for (const [chunkSize, maxInFlight] of matrix) {
  results.push(await runCase(chunkSize, maxInFlight, sizeBytes));
}
console.table(results);
