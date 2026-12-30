import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backendDir = path.join(rootDir, "backend");
const pythonExe = path.join(backendDir, ".venv", "Scripts", "python.exe");

const BACKEND_PORT = "8001";
const FRONTEND_PORT = "5174";
const E2E_BASE_URL = `http://localhost:${FRONTEND_PORT}`;

async function waitForUrl(url, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const backend = spawn(
  pythonExe,
  ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", BACKEND_PORT],
  {
    cwd: backendDir,
    env: {
      ...process.env,
      DROPLINK_ENV: "development",
      CORS_ORIGINS: `${E2E_BASE_URL},http://127.0.0.1:${FRONTEND_PORT}`,
      SUPABASE_URL: "",
      SUPABASE_SERVICE_ROLE_KEY: "",
      SUPABASE_JWT_SECRET: "test-super-secret-supabase-jwt-key-32bytes",
      STUN_URLS: "",
      TURN_URLS: "",
    },
    stdio: "inherit",
  }
);

const frontend = spawn(
  "pnpm",
  ["--filter", "@droplink/web", "exec", "vite", "--port", FRONTEND_PORT, "--strictPort"],
  {
    cwd: rootDir,
    shell: true,
    env: {
      ...process.env,
      VITE_API_BASE_URL: `http://127.0.0.1:${BACKEND_PORT}`,
      VITE_WS_BASE_URL: `ws://127.0.0.1:${BACKEND_PORT}`,
      VITE_SUPABASE_URL: "",
      VITE_SUPABASE_ANON_KEY: "",
      VITE_PUBLIC_APP_URL: E2E_BASE_URL,
    },
    stdio: "inherit",
  }
);

let exitCode = 1;
try {
  await Promise.all([
    waitForUrl(`http://127.0.0.1:${BACKEND_PORT}/health`),
    waitForUrl(E2E_BASE_URL),
  ]);

  exitCode = await new Promise((resolve) => {
    const pw = spawn("pnpm", ["--filter", "@droplink/web", "test:e2e"], {
      cwd: rootDir,
      shell: true,
      env: {
        ...process.env,
        E2E_BASE_URL,
      },
      stdio: "inherit",
    });
    pw.on("exit", (code) => resolve(code ?? 1));
  });
} finally {
  if (process.platform === "win32") {
    if (backend.pid) spawn("taskkill", ["/PID", String(backend.pid), "/T", "/F"], { stdio: "ignore" });
    if (frontend.pid) spawn("taskkill", ["/PID", String(frontend.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    backend.kill("SIGTERM");
    frontend.kill("SIGTERM");
  }
}

process.exit(exitCode);
