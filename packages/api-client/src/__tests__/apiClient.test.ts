import { describe, expect, it } from "vitest";
import { ApiError, DropLinkApiClient } from "../index.js";

describe("DropLinkApiClient", () => {
  it("attaches bearer token and maps device registration response", async () => {
    let seenAuth = "";
    const client = new DropLinkApiClient({
      baseUrl: "http://localhost:8000",
      wsUrl: "ws://localhost:8000/ws/signaling",
      getAccessToken: async () => "jwt-token-123",
      fetchImpl: async (_input, init) => {
        const headers = new Headers(init?.headers);
        seenAuth = headers.get("Authorization") ?? "";
        return new Response(
          JSON.stringify({
            id: "dev-1",
            user_id: "user-1",
            device_name: "Desktop",
            platform: "windows",
            device_fingerprint: "fp-1234567890abcdef",
            is_trusted: true,
            online: true,
            last_seen_at: "2026-12-30T00:00:00Z",
          }),
          { status: 201 }
        );
      },
    });

    const dev = await client.registerDevice({
      name: "Desktop",
      platform: "windows",
      deviceFingerprint: "fp-1234567890abcdef",
    });

    expect(seenAuth).toBe("Bearer jwt-token-123");
    expect(dev.id).toBe("dev-1");
    expect(dev.platform).toBe("windows");
  });

  it("throws ApiError with backend detail on HTTP failure", async () => {
    const client = new DropLinkApiClient({
      baseUrl: "http://localhost:8000",
      wsUrl: "ws://localhost:8000/ws/signaling",
      getAccessToken: async () => null,
      fetchImpl: async () =>
        new Response(JSON.stringify({ detail: "Invalid pairing invitation" }), {
          status: 404,
        }),
    });

    await expect(
      client.joinSession({ deviceId: "dev-1", pairingCode: "ABCD1234" })
    ).rejects.toThrow(ApiError);
  });
});
