# Greenovation Club MSIT (`Project-Greenovation`)

The official web platform, **Hybrid Cloudflare Edge Public API**, and **Decoupled Flask + MongoDB Custom Headless CMS** for **Greenovation Club — Meghnad Saha Institute of Technology (MSIT)**.

Built with **React 19 + TypeScript + Vite 6 + Tailwind CSS v4** on **Cloudflare Pages**, backed by a hardened **Python / Flask + MongoDB Atlas** CMS on **Render**, and scaled at the edge with **Cloudflare Pages Functions**.

---

## Architecture Overview

```mermaid
flowchart LR
  Visitor["Public Visitor Browser"] --> CF["Cloudflare Pages\n(Static Frontend + functions/api/[[path]].js)"]
  Admin["Admin / Super Admin"] --> CF

  CF -->|"Direct Edge Handling\n(/api/form-auth/*, /api/cloudinary-status)\nTurnstile + PoW + VPN/Bot Guard"| Visitor
  CF -->|"Edge Cached (20s TTL)\n/api/forms/public-results, /api/polls/results"| Render["Render Flask CMS\n(backend/app.py)"]
  CF -->|"Pre-Validated Submissions\n& All Admin / CMS / Publish Routes"| Render

  Render --> Mongo[("MongoDB Atlas\nCollections, Auth, Analytics, IP Locks")]
  Render --> Sheets["Google Apps Script / Sheets\n(Private Sheet Links)"]
  Render -->|"workflow_dispatch"| GHA["GitHub Actions\n(.github/workflows/deploy.yml)"]
  GHA -->|"vite build + wrangler pages deploy"| CF
```

### Hybrid Edge + Render Design
- **Public Read Traffic** (`/data/*.json`, images, PDFs) is served directly as static assets from **Cloudflare Pages CDN**.
- **Public Auth & High-Concurrency Endpoints** (`/api/form-auth/*`, `/api/cloudinary-status`) execute directly on **Cloudflare Pages Functions** ([`functions/api/[[path]].js`](functions/api/%5B%5Bpath%5D%5D.js)), eliminating cold starts and backend auth queue contention.
- **Public Poll & Post-Deadline Result Endpoints** (`/api/polls/results`, `/api/forms/public-results`) are **edge-cached for 20 seconds** at Cloudflare POPs.
- **Verified Form Submissions & Admin CMS Management** flow cleanly to the **Render Flask Backend** (`backend/`), where submissions are recorded atomically into **MongoDB Atlas** and optional **Google Sheets** destinations, and Admins/Super Admins manage all site content, analytics, and deployments.

---

## Live Environments & Portals

| Surface | Path / URL |
| --- | --- |
| **Production Website** | `https://greenovationclubmsit.pages.dev` |
| **Test / Staging Website** | `https://testenvironmentgcmsit.pages.dev` |
| **CMS Admin Portal** | `<backend-url>/admin/` |
| **CMS Super Admin Portal** | `<backend-url>/superadmin/` |
| **Backend Health Diagnostics** | `<backend-url>/api/health` |

---

## Key Features

### Public Frontend (`frontend/`)
- **SPA Routes:** `/` (`HomePage`), `/events` (`EventsPage`), `/events/:eventId/register` (`EventRegisterPage`), `/achievements` (`AchievementsPage`), `/members` (`MembersPage`), `/gallery` (`GalleryPage`), `/register` (`RegisterPage`), and `/contact` (`ContactPage`).
- **Dynamic Registration & Polls Engine:** Supports text, textarea, select, radio, checkbox, and poll fields, including optional question images and option images, custom CTA button labels, external redirect URLs, vertical single-column polls, and optional post-deadline public results viewing.
- **Direct Registration UX:** Direct links to `/events/:eventId/register` auto-scroll to the registration CTA, and successful form submissions smoothly scroll back to the confirmation screen with quick navigation back to the event.
- **Anti-Bot & Abuse Guardrails:** Cloudflare Turnstile widget with automatic Proof-of-Work (`SHA-256`) fallback, honeypot/telemetry/User-Agent checks, optional `1 Submission per IP` lock, and optional `VPN / Proxy / Tor` blocking.
- **Cloudinary / Local Media Switching:** Runtime image delivery toggle synced from `/api/cloudinary-status`.

### Custom Headless CMS (`backend/`)
- **Role-Separated Portals (`/admin/` & `/superadmin/`):** Scoped authentication, master sponsor hash generation/rotation, password reset via SMTP OTP, and Super Admin controls for deployment targets (`test` vs `prod`), Cloudinary mode, prod-to-test data sync, and user auditing.
- **Slide-Out Navigation & Overview Dashboard:** Top-left hamburger menu with an Overview/Home dashboard summarizing active events, open forms, roster stats, and target environment health.
- **Structured Collections (`frontend/public/data/*.json`):**
  - **Events (`events.json`):** Date/time scheduling, built-in form & poll builder, custom CTA & redirect URL, Google Apps Script `/exec` URL binding (scrubbed from public static JSON), and a full-width sectioned **Event Details & Analytics** view.
  - **Team & Personnel (`members.json`):** Categorized into `Core`, `Executive`, `Advisors`, `Faculty`, and `Past`, with quick tag filters for **`Current`** (`Core` + `Executive` + `Advisors`) and **`Past`**, plus structured tenure date ranges (`startDate` / `endDate`).
  - **Achievements (`achievements.json`), Magazines & Reports (`magazines.json`), Gallery (`gallery.json`),** and **Site & Recruitment Configuration (`site_config.json`)**.
- **Google-Forms-Style Analytics UI:** Summary KPIs, donut/pie charts, ranked poll bars, question-by-question visual breakdowns (with images), individual graphical form inspection, and responder country breakdown by IP.
- **One-Click Cloud Publish:** Commits updated JSON and uploaded media files to GitHub and triggers `.github/workflows/deploy.yml` (`workflow_dispatch`) to rebuild and deploy to Cloudflare Pages. Removed item assets are automatically cleaned up on publish.

---

## Repository Structure

```text
.
├── .github/workflows/
│   └── deploy.yml              # GitHub Actions: prod-to-test sync, Cloudinary sync, Vite build, Wrangler deploy
├── backend/
│   ├── app.py                  # Flask application entrypoint
│   ├── deploy_workers.ps1      # Windows PowerShell script to safely deploy Cloudflare Workers (test/prod/both)
│   ├── deploy_workers.sh       # Bash script to safely deploy Cloudflare Workers (test/prod/both)
│   ├── requirements.txt        # Python dependencies (Flask, pymongo, python-dotenv, cryptography, gunicorn)
│   ├── .env.example            # Backend environment variable reference
│   ├── cms/
│   │   ├── __init__.py         # Flask app factory, CORS, headers & blueprint registration
│   │   ├── auth_queue.py       # Bounded FIFO concurrency queue for backend auth routes
│   │   ├── config.py           # Environment config, directory paths & origin allowlists
│   │   ├── db.py               # MongoDB Atlas collections & local JSON staging helpers
│   │   ├── deploy.py           # GitHub Actions publish dispatcher & live sync engine
│   │   ├── form_auth.py        # MongoDB + Edge HMAC form_session verification & revocation
│   │   ├── keep_alive.py       # Background health self-pinger for Render Free instances
│   │   ├── security.py         # Password hashing (scrypt), signed proxy IP verification, rate limits
│   │   ├── sheets.py           # Google Apps Script / Sheets webhook submission forwarder
│   │   ├── vpn_check.py        # proxycheck.io / IP intelligence VPN & Tor detector
│   │   └── routes/             # Route blueprints (auth, collections, form_auth, media, pages, publish, superadmin)
│   ├── static/                 # Admin CSS & JS modular assets
│   └── templates/              # Flask Admin & Super Admin HTML templates
├── frontend/
│   ├── public/data/            # Canonical JSON stores (events, members, achievements, magazines, gallery, site_config)
│   ├── public/images/          # Hosted event, member, achievement, publication, form & gallery assets
│   ├── src/                    # React 19 + TypeScript pages, sections, hooks & utilities
│   ├── .env.example            # Frontend build env vars reference
│   └── package.json
├── functions/
│   └── api/[[path]].js         # Cloudflare Pages Functions Edge Worker (/api/* router, Edge auth & cache)
├── scripts/
│   └── sync-cloudinary.mjs     # Optional Cloudinary asset sync script
├── CMS_GUIDE.md                # Extended CMS usage notes
├── package.json                # Root workspace convenience scripts
└── wrangler.toml               # Cloudflare Pages configuration (frontend/dist output)
```

---

## Local Development Setup

### Prerequisites
- **Node.js** 20+ & **npm**
- **Python** 3.11+
- **MongoDB** (local instance or MongoDB Atlas URI)

### 1. Install Dependencies

```bash
# Install root/frontend packages
npm --prefix frontend install

# Create Python virtual environment & install backend dependencies
cd backend
python -m venv .venv
```

Activate the virtual environment and install packages:

```powershell
# Windows PowerShell
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

```bash
# macOS / Linux / Git Bash
source .venv/bin/activate
pip install -r requirements.txt
```

### 2. Configure Environment Variables
1. Copy `backend/.env.example` → `backend/.env` and populate your MongoDB URI (`MONGODB_URI`, `MONGODB_DB_NAME`), `FLASK_SECRET_KEY`, `MASTER_AUTH_HASH`, seed admin credentials, Turnstile keys (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`), optional `FORM_AUTH_SECRET`, SMTP settings, and GitHub publish credentials (`PUBLISH_MODE`, `GITHUB_TOKEN`, `GITHUB_REPO`, `GITHUB_BRANCH`, `GITHUB_WORKFLOW_FILE`).
2. Optionally copy `frontend/.env.example` → `frontend/.env` for local Vite builds (`VITE_TURNSTILE_SITE_KEY`, `VITE_CLOUDINARY_CLOUD_NAME`; leave `VITE_BACKEND_URL` empty in production builds so requests route through Cloudflare Pages Functions `/api/*`).
3. See `.env.cloudinary.example` if enabling Cloudinary image optimization.

### 3. Run Locally

```bash
# Terminal 1 — Start Vite Frontend (http://localhost:3000)
npm run dev

# Terminal 2 — Start Flask CMS Backend (http://localhost:8080/admin/ & /superadmin/)
npm run dev:backend
```

See [`backend/README.md`](backend/README.md) and [`CMS_GUIDE.md`](CMS_GUIDE.md) for default local development credentials and workflow walkthroughs.

---

## Deployment Architecture

### 1. Backend on Render (`backend/`)
- **Root Directory:** `backend`
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `gunicorn -w 1 --threads 16 -b 0.0.0.0:$PORT app:app`
- **Notes:** Pushing/merging changes to `main` automatically redeploys the Render service. Ensure `TURNSTILE_SECRET_KEY` (and optional `FORM_AUTH_SECRET`) match Cloudflare Pages so Render accepts Edge-minted `form_session` HMAC tokens seamlessly (`edgeFormAuth: true` on `/api/health`).

### 2. Frontend & Edge Worker on Cloudflare Pages (`frontend/` + `functions/`)
- **Automated CI (`workflow_dispatch`):** Clicking **Publish** in the CMS (or running **GitHub Actions → Deploy Frontend to Cloudflare Pages**) triggers `.github/workflows/deploy.yml`, building `frontend/dist` and deploying with `functions/api/[[path]].js`.
  - Keep **`VITE_BACKEND_URL` unset/removed** in GitHub Repository Variables so frontend calls go to same-origin `/api/*` via Cloudflare Pages Functions.
  - Configure **`BACKEND_URL`** (`https://your-render-service.onrender.com`), **`TURNSTILE_SECRET_KEY`**, and **`TURNSTILE_SITE_KEY`** in Cloudflare Pages environment variables/secrets for both `testenvironmentgcmsit` and `greenovationclubmsit`.
- **Quick CLI Worker Redeploy Scripts (`backend/`):**
  ```powershell
  # Windows PowerShell (deploy both test & prod, preserving each environment's live /data/*.json)
  .\backend\deploy_workers.ps1
  .\backend\deploy_workers.ps1 -Target test -SkipBuild
  .\backend\deploy_workers.ps1 -Target prod -SkipBuild
  ```
  ```bash
  # Bash (Git Bash / WSL / Linux / macOS)
  ./backend/deploy_workers.sh both --skip-build
  ./backend/deploy_workers.sh test --skip-build
  ./backend/deploy_workers.sh prod --skip-build
  ```

---

## License

This project is licensed under the **MIT License**. Maintained by **Greenovation Club — MSIT**.
