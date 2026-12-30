# DropLink Production Deployment Guide

DropLink is a **zero-database, zero-login, peer-to-peer** file-sharing app. File bytes stream directly between devices over WebRTC DataChannels, and pairing/Wi-Fi room discovery live ephemerally in memory (or Redis if scaled to multiple backend instances).

---

## Free Hosting Reality Check (Render vs Fly.io vs Vercel)

| Service | Role | Free Tier Details |
|---|---|---|
| **Vercel** | Web Frontend (`apps/web`) | Free Hobby tier, no credit card required, automatic HTTPS. |
| **Render** | Backend (`backend/`) | **Truly free without a credit card** (`750` hrs/month, Docker + WebSockets supported). Spins down after 15 mins of inactivity and wakes in ~30–60s on first request. |
| **Fly.io** | Backend (`backend/`) | Offers a **$5/month free allowance** when you add a credit card (without a card, it is only a 7-day `$1` trial). Keep to 1 small machine (`shared-cpu-1x`, 256 MB) so it stays within $5/mo; exceeding $5/mo triggers pay-as-you-go billing. |

---

## Step 1: Deploy Backend on Render (Free, No Credit Card)

1. Push your repository to **GitHub**.
2. Sign in to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Web Service**.
3. Connect your GitHub repository.
4. Set these exact values:
   - **Language / Runtime**: `Docker`
   - **Branch**: `main`
   - **Root Directory**: *(leave blank — uses repo root)*
   - **Dockerfile Path**: `infrastructure/deployment/Dockerfile.backend`
   - **Docker Build Context Directory**: `.`
   - **Instance Type**: `Free` (`0.1 CPU`, `512 MB RAM`)
   - **Health Check Path**: `/health`
5. Under **Environment Variables**, add:
   - `DROPLINK_ENV` = `production`
   - `PORT` = `10000`
   - `STUN_URLS` = `stun:stun.l.google.com:19302`
   - `SUPABASE_JWT_SECRET` = *(any 64-char random hex string, e.g. from `openssl rand -hex 32`)*
   - `CORS_ORIGINS` = `https://your-app.vercel.app` *(update this right after deploying Vercel in Step 3)*
6. Click **Create Web Service**.
7. Once deployed, copy your Render URL (e.g., `https://droplink-backend.onrender.com`) and test `https://droplink-backend.onrender.com/health`.

> [!NOTE]
> Render Free tier supports active WebSockets, and sleeps after 15 minutes with zero traffic. On the first open after sleeping, allow ~30–60 seconds for the backend container to wake up. Keep **Instances = 1** so in-memory pairing and Wi-Fi room discovery share state without Redis.

---

## Step 2: Alternative — Deploy Backend on Fly.io

Use [fly.toml](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/fly.toml) from the repository root (`drop/`).

1. Install Fly CLI on Windows (PowerShell):
   ```powershell
   pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"
   ```
2. Sign in (and add a billing card in the Fly dashboard if you want the ongoing `$5/mo` Free Plan allowance instead of the 7-day trial):
   ```powershell
   fly auth login
   ```
3. Edit `app = "droplink-backend"` in [fly.toml](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/fly.toml) to a globally unique name (e.g., `droplink-yourname`).
4. Create the app without deploying yet:
   ```powershell
   cd c:\Users\rohit\OneDrive\Desktop\drop
   fly apps create droplink-yourname
   ```
5. Set your secrets (replace `your-app.vercel.app` with your Vercel domain after Step 3):
   ```powershell
   fly secrets set `
     SUPABASE_JWT_SECRET="<random-64-char-hex>" `
     CORS_ORIGINS="https://your-app.vercel.app" `
     -c infrastructure/deployment/fly.toml -a droplink-yourname
   ```
6. Deploy from the **repository root** (`drop/`):
   ```powershell
   fly deploy --config infrastructure/deployment/fly.toml --app droplink-yourname --ha=false
   ```
   *(Passing `--ha=false` deploys **1 machine** instead of 2 so in-memory Wi-Fi rooms/pairing codes stay on one machine and usage stays minimal.)*
7. Verify:
   ```powershell
   curl https://droplink-yourname.fly.dev/health
   ```

---

## Step 3: Deploy Web Frontend on Vercel (Free)

1. Go to [vercel.com](https://vercel.com) → **Add New → Project** → import your GitHub repo.
2. Configure **Build & Output Settings** (matching [vercel.json](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/vercel.json)):
   - **Root Directory**: `.` (repo root)
   - **Framework Preset**: `Vite`
   - **Install Command**: `pnpm install --frozen-lockfile`
   - **Build Command**: `pnpm turbo run build --filter=@droplink/web`
   - **Output Directory**: `apps/web/dist`
   *(If you want SPA route rewrites automatically, copy [vercel.json](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/deployment/vercel.json) to the repo root `vercel.json` before pushing.)*
3. Add **Environment Variables** in Vercel:
   - For **Render**:
     ```env
     VITE_API_BASE_URL=https://droplink-backend.onrender.com
     VITE_WS_BASE_URL=wss://droplink-backend.onrender.com
     VITE_PUBLIC_APP_URL=https://your-app.vercel.app
     ```
   - Or for **Fly.io**:
     ```env
     VITE_API_BASE_URL=https://droplink-yourname.fly.dev
     VITE_WS_BASE_URL=wss://droplink-yourname.fly.dev
     VITE_PUBLIC_APP_URL=https://your-app.vercel.app
     ```
4. Click **Deploy**, copy your live `https://...vercel.app` URL, and update `CORS_ORIGINS` on Render or Fly.io to match it (`https://your-app.vercel.app`, no trailing slash).

---

## Step 4: Verify Live Cross-Device Sharing

1. Open `https://your-app.vercel.app` on your **PC browser** and **phone browser** on the **same Wi-Fi**.
2. Confirm both show `ONLINE` and appear under **Devices on Same Wi-Fi**.
3. Click **Connect** → **Approve** → badge turns to `P2P`.
4. Send a file → verify `SHA-256 matched` → click **Save**.
5. Test **Scan QR** (built-in camera scanner) or scan with your phone's Camera app across different networks (e.g., Wi-Fi + 5G).

---

## Optional: Strict NAT Relay (`coturn`) & Multi-Instance Scaling (`Redis`)

- **Strict Firewalls / Cellular**: If two devices on different networks cannot connect directly with STUN alone, run `coturn` on a VPS using [turnserver.conf.template](file:///c:/Users/rohit/OneDrive/Desktop/drop/infrastructure/turn/turnserver.conf.template) and set `TURN_URLS` + `TURN_SHARED_SECRET` on your backend.
- **Scaling Above 1 Backend Instance**: Provision a Redis instance (e.g., Upstash free tier) and set `REDIS_URL=rediss://...` on the backend.
