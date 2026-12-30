import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";

const TEST_JWT_SECRET = "test-super-secret-supabase-jwt-key-32bytes";

function signHs256Jwt(sub: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      email,
      role: "authenticated",
      aud: "authenticated",
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString("base64url");
  const sig = createHmac("sha256", TEST_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

test.describe("DropLink Browser-to-Browser WebRTC P2P", () => {
  test("pairs two browsers via code, approves, and transfers a multi-chunk file with SHA-256 verification", async ({
    browser,
  }) => {
    const aliceCtx = await browser.newContext({ acceptDownloads: true });
    const bobCtx = await browser.newContext({ acceptDownloads: true });
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();
    alicePage.on("pageerror", (err) => console.error("[Alice pageerror]", err));
    bobPage.on("pageerror", (err) => console.error("[Bob pageerror]", err));

    const aliceToken = signHs256Jwt("e2e-alice-1", "alice@droplink.test");
    const bobToken = signHs256Jwt("e2e-bob-1", "bob@droplink.test");

    // 1. Authenticate both browsers
    await alicePage.goto("/auth");
    await alicePage.getByRole("button", { name: "JWT Token" }).click();
    await alicePage.locator("textarea").fill(aliceToken);
    await alicePage.getByRole("button", { name: "Continue to DropLink" }).click();
    await expect(alicePage).toHaveURL(/\/dashboard$/);
    await expect(alicePage.getByText("ONLINE").first()).toBeVisible();

    await bobPage.goto("/auth");
    await bobPage.getByRole("button", { name: "JWT Token" }).click();
    await bobPage.locator("textarea").fill(bobToken);
    await bobPage.getByRole("button", { name: "Continue to DropLink" }).click();
    await expect(bobPage).toHaveURL(/\/dashboard$/);
    await expect(bobPage.getByText("ONLINE").first()).toBeVisible();

    // 2. Alice generates pairing code (SPA navigation preserves WebSocket & WebRTC state)
    await alicePage.getByRole("link", { name: "QR Pairing" }).click();
    await alicePage.getByRole("button", { name: "Generate Invite" }).click();
    const pairingCode = (await alicePage.getByTestId("pairing-code-value").textContent())?.trim();
    expect(pairingCode).toMatch(/^[0-9A-Z]{8}$/);

    // 3. Bob rejects an invalid code first
    await bobPage.getByRole("link", { name: "QR Pairing" }).click();
    await bobPage.locator("input[type='text']").fill("INVALID1");
    await bobPage.getByRole("button", { name: "Request Pairing Approval" }).click();
    await expect(bobPage.getByText(/Invalid, expired, or already used/i)).toBeVisible();

    // 4. Bob joins with Alice's real code -> Alice approves
    await bobPage.locator("input[type='text']").fill(pairingCode!);
    await bobPage.getByRole("button", { name: "Request Pairing Approval" }).click();

    await expect(alicePage.getByText("Approve Device Pairing?")).toBeVisible();
    await alicePage.getByRole("button", { name: "Approve Pairing" }).click();

    // Wait for WebRTC DataChannel to report active on both Alice and Bob
    await expect(alicePage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(bobPage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });

    // 5. Alice sends a 400 KB binary file on /send
    const payload = Buffer.alloc(400 * 1024);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (i * 17 + 3) & 0xff;
    }

    await alicePage.getByRole("link", { name: "Send Files" }).click();
    await alicePage.locator("input[type='file']").setInputFiles({
      name: "telemetry-bundle.bin",
      mimeType: "application/octet-stream",
      buffer: payload,
    });
    await alicePage.getByRole("button", { name: "Start Transfer" }).click();

    // 6. Bob accepts incoming transfer prompt and receives verified file
    await expect(bobPage.getByText("Incoming File Transfer")).toBeVisible({ timeout: 10_000 });
    await bobPage.getByRole("button", { name: "Accept & Save" }).click();

    await bobPage.getByRole("link", { name: "Receive" }).click();
    await expect(bobPage.getByText("telemetry-bundle.bin")).toBeVisible({ timeout: 15_000 });
    await expect(bobPage.getByText("SHA-256 matched")).toBeVisible();

    // Verify downloaded Blob bytes match original
    const downloadPromise = bobPage.waitForEvent("download");
    await bobPage.getByRole("link", { name: "Save" }).click();
    const download = await downloadPromise;
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).equals(payload)).toBe(true);

    await aliceCtx.close();
    await bobCtx.close();
  });
});
