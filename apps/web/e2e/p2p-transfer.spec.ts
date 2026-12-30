import { expect, test } from "@playwright/test";

test.describe("DropLink Simple Direct Sharing", () => {
  test("auto-discovers device on same Wi-Fi, connects in 1 click, and transfers verified file", async ({
    browser,
  }) => {
    const aliceCtx = await browser.newContext({ acceptDownloads: true });
    const bobCtx = await browser.newContext({ acceptDownloads: true });
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();

    // 1. Both open root directly with zero login
    await alicePage.goto("/");
    await expect(alicePage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });

    await bobPage.goto("/");
    await expect(bobPage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });

    // 1b. Bob renames his device and Alice sees the updated name on Same Wi-Fi
    await bobPage.getByRole("button", { name: "Rename" }).click();
    await bobPage.getByLabel("Device name").fill("Bob Pixel Phone");
    await bobPage.getByRole("button", { name: "Save" }).click();
    await expect(bobPage.getByTestId("local-device-name")).toHaveText("Bob Pixel Phone");
    await expect(alicePage.getByText("Bob Pixel Phone")).toBeVisible({ timeout: 10_000 });

    // 2. Same-Wi-Fi discovery shows the peer device automatically; 1-click Connect pairs immediately
    await expect(alicePage.getByRole("button", { name: /Connect/i })).toBeVisible({
      timeout: 10_000,
    });
    await alicePage.getByRole("button", { name: /Connect/i }).first().click();

    // 3. WebRTC P2P connects automatically with NO connection approval needed
    await expect(alicePage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(bobPage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });

    // 5. Alice drops/selects a 400 KB binary file
    const payload = Buffer.alloc(400 * 1024);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (i * 19 + 5) & 0xff;
    }

    await alicePage.locator("input[type='file']").first().setInputFiles({
      name: "wifi-drop.bin",
      mimeType: "application/octet-stream",
      buffer: payload,
    });

    // 6. Bob accepts and receives verified file
    await expect(bobPage.getByText("Incoming File Transfer")).toBeVisible({ timeout: 10_000 });
    await bobPage.getByRole("button", { name: "Accept & Receive" }).click();

    await expect(bobPage.getByText("wifi-drop.bin")).toBeVisible({ timeout: 15_000 });
    await expect(bobPage.getByText("SHA-256 matched")).toBeVisible();

    const downloadPromise = bobPage.waitForEvent("download");
    await bobPage.getByRole("link", { name: "Save" }).click();
    const download = await downloadPromise;
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).equals(payload)).toBe(true);

    // 7. Bob sends a reply file back to Alice over the same paired connection
    const replyPayload = Buffer.from("reply-from-bob-verified");
    await bobPage.locator("input[type='file']").first().setInputFiles({
      name: "reply.txt",
      mimeType: "text/plain",
      buffer: replyPayload,
    });

    await expect(alicePage.getByText("Incoming File Transfer")).toBeVisible({ timeout: 10_000 });
    await alicePage.getByRole("button", { name: "Accept & Receive" }).click();

    await expect(alicePage.getByText("reply.txt")).toBeVisible({ timeout: 15_000 });
    await expect(alicePage.getByText("SHA-256 matched")).toBeVisible();

    // 7b. Instant Text & Link Beam (bidirectional with delivery ack + zero duplicates)
    await alicePage
      .getByPlaceholder(/Beam a URL, Wi-Fi password/i)
      .fill("https://example.com/droplink-test");
    await alicePage.getByRole("button", { name: /^Beam$/i }).click();
    await expect(
      bobPage.getByLabel("Instant Messages").getByText("https://example.com/droplink-test")
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(bobPage.getByRole("link", { name: "Open" })).toBeVisible();
    await expect(alicePage.getByLabel("Delivered")).toBeVisible({ timeout: 10_000 });

    await bobPage
      .getByPlaceholder(/Beam a URL, Wi-Fi password/i)
      .fill("Reply from Bob instant message");
    await bobPage.getByRole("button", { name: /^Beam$/i }).click();
    await expect(
      alicePage.getByLabel("Instant Messages").getByText("Reply from Bob instant message")
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(bobPage.getByLabel("Delivered")).toBeVisible({ timeout: 10_000 });

    // 7c. Auto-accept + File Preview + Download .zip bundle
    await bobPage.getByRole("button", { name: /Auto-accept/i }).click();
    await alicePage.locator("input[type='file']").first().setInputFiles({
      name: "auto-note.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("instant-auto-accepted-content"),
    });
    await expect(bobPage.getByText("auto-note.txt")).toBeVisible({ timeout: 15_000 });
    await bobPage.getByRole("button", { name: "Preview auto-note.txt" }).click();
    await expect(bobPage.getByText("instant-auto-accepted-content")).toBeVisible({
      timeout: 10_000,
    });
    await bobPage.getByRole("button", { name: "Close preview" }).click();

    const zipDownloadPromise = bobPage.waitForEvent("download");
    await bobPage.getByRole("button", { name: /Download \.zip/i }).click();
    const zipDownload = await zipDownloadPromise;
    const zipStream = await zipDownload.createReadStream();
    const zipChunks: Buffer[] = [];
    for await (const c of zipStream) {
      zipChunks.push(Buffer.from(c));
    }
    const zipBuf = Buffer.concat(zipChunks);
    expect(zipBuf.subarray(0, 2).toString()).toBe("PK");

    // 8. Disconnect returns Alice cleanly to pairing mode
    await alicePage.getByRole("button", { name: /Disconnect/i }).click();
    await expect(alicePage.getByTestId("pairing-code-value")).toBeVisible({ timeout: 10_000 });

    await aliceCtx.close();
    await bobCtx.close();
  });

  test("pairs two devices via 8-char QR/pairing code with zero login", async ({ browser }) => {
    const aliceCtx = await browser.newContext();
    const bobCtx = await browser.newContext();
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();

    await alicePage.goto("/");
    await expect(alicePage.getByTestId("pairing-code-value")).toBeVisible({ timeout: 10_000 });
    const code = (await alicePage.getByTestId("pairing-code-value").textContent())?.trim();
    expect(code).toMatch(/^[0-9A-Z]{8}$/);

    await bobPage.goto("/");
    await expect(bobPage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });
    await bobPage.locator("input[type='text']").fill(code!);
    await bobPage.getByRole("button", { name: "Join" }).click();

    await expect(alicePage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(bobPage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });

    await aliceCtx.close();
    await bobCtx.close();
  });
});
