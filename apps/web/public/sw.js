const SHELL_CACHE = "droplink-shell-v1";
const SHARE_CACHE = "droplink-share-intake-v1";

const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("droplink-shell-") && k !== SHELL_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const title = String(formData.get("title") || "").trim();
    const text = String(formData.get("text") || "").trim();
    const url = String(formData.get("url") || "").trim();
    const rawFiles = formData.getAll("files");

    await caches.delete(SHARE_CACHE);
    const cache = await caches.open(SHARE_CACHE);
    const fileMeta = [];

    for (let i = 0; i < rawFiles.length; i++) {
      const item = rawFiles[i];
      if (item && typeof item === "object" && "arrayBuffer" in item) {
        const key = `/_shared/file-${i}`;
        const name = item.name || `shared-file-${i + 1}`;
        const type = item.type || "application/octet-stream";
        const buf = await item.arrayBuffer();
        await cache.put(
          key,
          new Response(buf, {
            headers: {
              "Content-Type": type,
              "X-File-Name": encodeURIComponent(name),
            },
          })
        );
        fileMeta.push({ key, name, type, size: buf.byteLength });
      }
    }

    await cache.put(
      "/_shared/meta.json",
      new Response(JSON.stringify({ title, text, url, files: fileMeta }), {
        headers: { "Content-Type": "application/json" },
      })
    );
  } catch {
    // Redirect cleanly even if share payload couldn't be parsed
  }

  return Response.redirect("/?shared=1", 303);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Android / OS Web Share Target intake
  if (request.method === "POST" && url.origin === self.location.origin && url.pathname === "/share-target") {
    event.respondWith(handleShareTarget(request));
    return;
  }

  // Never intercept non-GET, cross-origin, API, or WebSocket traffic
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws/")
  ) {
    return;
  }

  // Network-first for HTML navigations so Vercel updates load immediately
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(SHELL_CACHE).then((c) => c.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match("/") || Response.error())
    );
    return;
  }

  // Cache-first for fingerprinted static assets & icons
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              void caches.open(SHELL_CACHE).then((c) => c.put(request, copy));
            }
            return res;
          })
      )
    );
  }
});
