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

  test("adapts cleanly across mobile (360px), tablet (820px), and desktop (1440px) with zero overflow", async ({
    browser,
  }) => {
    const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const mobileCtx = await browser.newContext({ viewport: { width: 360, height: 800 } });
    const desktopPage = await desktopCtx.newPage();
    const mobilePage = await mobileCtx.newPage();

    await desktopPage.goto("/");
    await expect(desktopPage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });
    await mobilePage.goto("/");
    await expect(mobilePage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });

    // Unpaired overflow checks across mobile, tablet, desktop
    for (const [label, page] of [
      ["desktop-unpaired", desktopPage],
      ["mobile-unpaired", mobilePage],
    ] as const) {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `${label} horizontal overflow`).toBeLessThanOrEqual(1);
    }

    // Check tablet viewport in unpaired state as well
    await mobilePage.setViewportSize({ width: 820, height: 1180 });
    const tabletUnpairedOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(tabletUnpairedOverflow, "tablet-unpaired horizontal overflow").toBeLessThanOrEqual(1);
    await mobilePage.setViewportSize({ width: 360, height: 800 });

    // Pair desktop with mobile via 1-click Wi-Fi discovery
    await expect(desktopPage.getByRole("button", { name: /Connect/i })).toBeVisible({
      timeout: 10_000,
    });
    await desktopPage.getByRole("button", { name: /Connect/i }).first().click();
    await expect(desktopPage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(mobilePage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });

    // On mobile (360px), workspace switcher tabs are visible and horizontal overflow is 0
    await expect(mobilePage.getByRole("tab", { name: /Files & Folders/i })).toBeVisible();
    await expect(mobilePage.getByRole("tab", { name: /Messages/i })).toBeVisible();

    // Desktop sends a message -> mobile sees incoming preview banner while on Files tab
    await desktopPage
      .getByPlaceholder(/Beam a URL, Wi-Fi password/i)
      .fill("Hello mobile from desktop!");
    await desktopPage.getByRole("button", { name: /^Beam$/i }).click();

    await expect(mobilePage.getByText(/New message from/i)).toBeVisible({ timeout: 10_000 });
    await mobilePage.getByText(/New message from/i).click();
    await expect(
      mobilePage.getByLabel("Instant Messages").getByText("Hello mobile from desktop!")
    ).toBeVisible();

    // Verify zero horizontal overflow in paired state on mobile, tablet, and desktop
    const mobilePairedOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(mobilePairedOverflow, "mobile-paired horizontal overflow").toBeLessThanOrEqual(1);

    await mobilePage.setViewportSize({ width: 820, height: 1180 });
    await expect(mobilePage.getByLabel("Instant Messages")).toBeVisible();
    const tabletPairedOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(tabletPairedOverflow, "tablet-paired horizontal overflow").toBeLessThanOrEqual(1);

    const desktopPairedOverflow = await desktopPage.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(desktopPairedOverflow, "desktop-paired horizontal overflow").toBeLessThanOrEqual(1);

    await desktopCtx.close();
    await mobileCtx.close();
  });

  test("connects to multiple devices simultaneously and broadcasts files and messages to all of them", async ({
    browser,
  }) => {
    const aliceCtx = await browser.newContext();
    const bobCtx = await browser.newContext();
    const charlieCtx = await browser.newContext();
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();
    const charliePage = await charlieCtx.newPage();

    await alicePage.goto("/");
    await expect(alicePage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });
    await bobPage.goto("/");
    await expect(bobPage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });
    await charliePage.goto("/");
    await expect(charliePage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });

    // Rename Bob & Charlie so Alice can target each clearly
    await bobPage.getByRole("button", { name: "Rename" }).click();
    await bobPage.getByLabel("Device name").fill("Bob Phone");
    await bobPage.getByRole("button", { name: "Save" }).click();

    await charliePage.getByRole("button", { name: "Rename" }).click();
    await charliePage.getByLabel("Device name").fill("Charlie Tablet");
    await charliePage.getByRole("button", { name: "Save" }).click();

    // 1. Alice connects to Bob Phone first
    await expect(alicePage.getByRole("button", { name: /Bob Phone/i })).toBeVisible({
      timeout: 10_000,
    });
    await alicePage.getByRole("button", { name: /Bob Phone/i }).click();
    await expect(bobPage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });

    // 2. While STILL connected to Bob Phone, Charlie joins Alice via Alice's always-visible QR/8-char code (cross-network flow)
    await expect(alicePage.getByTestId("paired-qr-code-value")).toBeVisible({ timeout: 10_000 });
    const crossNetCode = (await alicePage.getByTestId("paired-qr-code-value").textContent())?.trim();
    expect(crossNetCode).toMatch(/^[0-9A-Z]{8}$/);
    await charliePage.locator("input[type='text']").fill(crossNetCode!);
    await charliePage.getByRole("button", { name: "Join" }).click();
    await expect(
      charliePage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)
    ).toBeVisible({ timeout: 15_000 });

    // Alice now sees both peers connected simultaneously AND auto-generates a fresh QR code for a 3rd device
    await expect(alicePage.getByText("Connected (2)")).toBeVisible({ timeout: 10_000 });
    await expect(alicePage.getByTestId("paired-qr-code-value")).toBeVisible({ timeout: 10_000 });

    // Both Bob and Charlie enable Auto-accept
    await bobPage.getByRole("button", { name: /Auto-accept/i }).click();
    await charliePage.getByRole("button", { name: /Auto-accept/i }).click();

    // 3. Alice switches to "All (2) Devices" and sends a file + message to BOTH simultaneously
    await alicePage.getByRole("button", { name: /All \(2\) Devices/i }).click();

    await alicePage.locator("input[type='file']").first().setInputFiles({
      name: "broadcast.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("shared-with-bob-and-charlie"),
    });

    await expect(bobPage.getByText("broadcast.txt")).toBeVisible({ timeout: 15_000 });
    await expect(bobPage.getByText("SHA-256 matched")).toBeVisible();
    await expect(charliePage.getByText("broadcast.txt")).toBeVisible({ timeout: 15_000 });
    await expect(charliePage.getByText("SHA-256 matched")).toBeVisible();

    await alicePage
      .getByPlaceholder(/Beam a URL, Wi-Fi password/i)
      .fill("Hello both devices at once!");
    await alicePage.getByRole("button", { name: /^Beam$/i }).click();
    await expect(
      bobPage.getByLabel("Instant Messages").getByText("Hello both devices at once!")
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      charliePage.getByLabel("Instant Messages").getByText("Hello both devices at once!")
    ).toBeVisible({ timeout: 10_000 });

    // 4. Alice disconnects ONLY Bob Phone; Charlie Tablet stays connected
    await alicePage.getByRole("button", { name: "Disconnect Bob Phone" }).click();
    await expect(alicePage.getByRole("heading", { name: "Charlie Tablet" })).toBeVisible({
      timeout: 10_000,
    });

    await alicePage
      .getByPlaceholder(/Beam a URL, Wi-Fi password/i)
      .fill("Only for Charlie");
    await alicePage.getByRole("button", { name: /^Beam$/i }).click();
    await expect(
      charliePage.getByLabel("Instant Messages").getByText("Only for Charlie")
    ).toBeVisible({ timeout: 10_000 });

    await aliceCtx.close();
    await bobCtx.close();
    await charlieCtx.close();
  });

  test("supports PairDrop-style Public Rooms via ?room= link and remembers paired devices", async ({
    browser,
  }) => {
    const aliceCtx = await browser.newContext();
    const bobCtx = await browser.newContext();
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();

    await alicePage.goto("/");
    await expect(alicePage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });

    // 1. Alice creates an instant Public Room
    await alicePage.getByRole("button", { name: /Public Room/i }).click();
    await alicePage.getByRole("button", { name: /Create Instant Public Room/i }).click();
    const roomCode = (
      await alicePage.getByTestId("active-public-room-code").textContent()
    )?.trim();
    expect(roomCode).toMatch(/^[A-Z0-9]{5}$/);
    await alicePage.getByRole("button", { name: "Done" }).click();

    // 2. Bob opens the ?room= deep-link directly -> auto-joins the same Public Room
    await bobPage.goto(`/?room=${roomCode}`);
    await expect(bobPage.getByText("ONLINE").first()).toBeVisible({ timeout: 10_000 });
    await expect(bobPage.getByRole("button", { name: new RegExp(roomCode!, "i") })).toBeVisible({
      timeout: 10_000,
    });

    // Alice sees Bob with the ROOM discovery tag and pairs in 1 click
    await expect(alicePage.getByText("ROOM").first()).toBeVisible({ timeout: 10_000 });
    await alicePage.getByRole("button", { name: /Connect/i }).first().click();
    await expect(alicePage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });
    await expect(bobPage.getByText(/Direct peer-to-peer WebRTC DataChannel active/i)).toBeVisible({
      timeout: 15_000,
    });

    // 3. After disconnecting, both devices persist in Remembered Devices for future cross-network auto-discovery
    await alicePage.getByRole("button", { name: /Disconnect/i }).click();
    await expect(alicePage.getByText(/Remembered Devices \(1\)/i)).toBeVisible({ timeout: 10_000 });

    await aliceCtx.close();
    await bobCtx.close();
  });
});
