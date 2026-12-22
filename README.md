# Nahali Coiff — Barber Shop Booking Platform

Nahali Coiff is a full-stack booking platform for a barber shop: a Next.js PWA for clients,
barbers and the shop owner, backed by an Express API and PostgreSQL (Supabase).
It handles real-time appointment booking, a waiting list that offers freed slots
automatically, walk-in customers, in-app messages, push notifications and loyalty points.
The interface is available in English, French and Arabic.

---

## Screenshots

### Landing page

![Landing page](docs/screenshots/01-landing.png)

### Sign in

![Sign in page](docs/screenshots/02-login.png)

### Create account (client or owner)

![Create account page](docs/screenshots/03-register.png)

### Barber dashboard (light theme)

![Barber dashboard](docs/screenshots/04-barber-dashboard.png)

### Barber dashboard (dark theme)

![Barber dashboard dark theme](docs/screenshots/05-barber-dashboard-dark.png)

### Barber calendar

![Barber calendar with appointments, days off and waiting list](docs/screenshots/06-barber-calendar.png)

> The screenshots show seeded test data. The same pages are shown in the `screenshots/`
> folder during the design work (landing options, icons, responsive checks).

---

## Features

### For clients
- Book an appointment by service, barber, day and time slot.
- Reschedule or cancel an appointment.
- Join the waiting list and get an offer when a slot frees up ("self-bump" to a better time).
- Chat with the barber from the app.
- Earn loyalty points on each visit and redeem rewards.
- Build a credibility score (completed visits, reviews, cancellations).
- Receive notifications in the app and push notifications on the phone or desktop.
- Install the app on the phone or desktop as a PWA, with an offline page.

### For barbers
- Daily and weekly calendar with today's timeline, breaks and free gaps.
- Confirm, complete or cancel appointments.
- Book walk-in clients and move them into a free slot.
- Block days off.
- Revenue chart (weekly and monthly) and ratings overview.
- Settings for services, working hours and profile.

### For the shop owner
- Dashboard with the shop activity.
- Manage barbers (promote accounts, view activity) and clients.
- Manage services, prices and shop settings.
- Monitor errors: the API mirrors server faults and 429 responses into the owner's
  error page, with groups, environment and timelines.
- Real-time updates over Server-Sent Events (SSE), without page refresh.

### Quality and safety
- JWT authentication, password hashing with bcrypt, rate limiting and Helmet.
- Role-based access control (client, barber, owner).
- Database-level appointment overlap guard (PostgreSQL `EXCLUDE USING gist`
  constraint `appointments_no_overlap`), applied automatically on backend boot.
- Shop clock pinned to the shop timezone (`Africa/Tunis`), so reminders and "today"
  never shift with the server timezone.
- 238 backend unit and regression tests (`npm test`), all passing.

---

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4 |
| Charts | Recharts |
| Backend | Node.js (18+), Express 4 |
| Database | PostgreSQL on Supabase (18 tables, SQL schema in `src/migrations/schema.sql`) |
| Storage | Supabase Storage (avatar bucket) |
| Real time | Server-Sent Events hub (`src/services/realtime.js`) |
| Push | Web Push with VAPID (`web-push`) |
| Auth | JWT, bcryptjs, token versioning |
| Scheduler | `node-cron` in process, or external cron (`POST /api/v1/cron/run`) |
| Tests | Node built-in test runner (`node --test`) |
| Hosting | Vercel (frontend), Render (backend), cron-job.org (schedule) |

---

## Project structure

```
NahaliBS/
├── frontend/                     # Next.js PWA
│   ├── src/app/
│   │   ├── (auth)/login, register
│   │   ├── client/               # appointments, dashboard, messages, profile, waiting-list
│   │   ├── barber/               # calendar, dashboard, messages, settings
│   │   └── owner/                # appointments, barbers, clients, dashboard, errors, settings
│   ├── src/components/           # shared UI (booking modal, portal shell, push manager...)
│   ├── src/lib/
│   │   ├── brand.ts              # brand name, address, phone, SEO keywords
│   │   ├── i18n.tsx, i18n/       # EN, FR, AR translations
│   │   ├── useRealtime.ts        # SSE hook
│   │   └── ...                   # dates, money, validation, offline queue, pwa
│   └── public/                   # icons, manifest assets, service worker, offline page
├── src/
│   ├── config/                   # database pool + auto migration, cors, timezone
│   ├── middleware/               # auth, upload, error handler, validation
│   ├── models/                   # users, appointments, barbers, loyalty, credibility, services
│   ├── routes/                   # 15 route modules (auth, appointments, waiting list...)
│   ├── services/                 # waiting list engine, realtime hub, notifications, reminders
│   ├── migrations/schema.sql     # full PostgreSQL schema
│   ├── utils/                    # dates, timing, authorization, logs, error groups
│   └── seed*.js                  # demo data scripts
├── scripts/                      # tests, audits, health check, workload simulator, icon tools
├── docs/
│   ├── NEW-SHOP-SETUP.md         # guide to rebrand and deploy for a new shop
│   ├── OVERLAP-GUARD.md          # double-booking guard: migration, check and rollback
│   ├── IPHONE-PUSH-CHECKLIST.md  # manual push test checklist for iOS
│   └── screenshots/              # screenshots used in this README
├── screenshots/                  # design references (landing, icons, responsive checks)
├── server.js                     # Express entry point
├── render.yaml                   # Render blueprint
├── .env.example                  # backend environment template
└── package.json                  # backend scripts and dependencies
```

---

## Run it locally

### Requirements

- **Node.js 18 or newer** and npm (tested on Node 24)
- **A PostgreSQL database**. Supabase free tier is the simplest: create a project at
  [supabase.com](https://supabase.com).
- A Supabase Storage bucket named `avatars` (public), for profile photos.

### 1. Get the code

```bash
git clone https://github.com/thecopyninja07-source/NahaliBarber.git
cd NahaliBarber
```

### 2. Create the database

1. Open your Supabase project → **SQL Editor**.
2. Paste the content of `src/migrations/schema.sql` and run it.
3. Create a **public** Storage bucket named `avatars`.
4. In **Project Settings → API**, copy the project URL, the service role key and the
   database connection string.

The appointment overlap guard is applied automatically on the first backend start.
`GET /health` shows whether it is active. See `docs/OVERLAP-GUARD.md` if you want to
apply or roll it back by hand.

### 3. Start the backend

```bash
npm install
cp .env.example .env
```

Edit `.env` and fill at least `DATABASE_URL`, `SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY`. For local work you can set `RUN_CRON` empty so the
in-process scheduler runs.

```bash
npm run seed      # optional: add demo barbers, clients, services and appointments
npm start         # or: npm run dev (auto-restart with nodemon)
```

The API listens on **http://localhost:5000**. Check it with
http://localhost:5000/health.

> `npm run seed` writes test data to the database in `DATABASE_URL`. Use it on a
> development project only.

### 4. Start the frontend

In a second terminal:

```bash
cd frontend
npm install
echo "NEXT_PUBLIC_API_URL=http://localhost:5000" > .env.local
npm run dev
```

Open **http://localhost:3000**.

### 5. First account

- Register on `/register`. Choose **Owner** and enter the value of
  `OWNER_REGISTRATION_SECRET` from your `.env`. The owner can then promote barber
  accounts and fill shop settings.
- Or use the seeded demo accounts after `npm run seed` (see the script for emails;
  password `test1234`).

### Stop

Press `Ctrl+C` in each terminal.

---

## Environment variables

### Backend (`.env`)

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string (Supabase pooler, port 6543). |
| `DATABASE_SSL` | yes in prod | `true` for Supabase. |
| `DB_POOL_MAX` | no | Connection pool size (default 10). |
| `SUPABASE_URL` | yes | Supabase project URL (avatars bucket). |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Server-only key for Storage uploads and deletes. Never commit it. |
| `JWT_SECRET` | yes | Secret that signs login tokens. Use a long random string. |
| `OWNER_REGISTRATION_SECRET` | yes | Code required to register an owner account. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_EMAIL` | for push | Web Push keys (`web-push generate-vapid-keys`). |
| `WALKIN_PASSWORD` | for walk-ins | Password the barber enters to book a walk-in client. |
| `OFFER_WINDOW_MIN` | no | Minutes a waiting-list offer stays valid (default 5). |
| `RUN_CRON` | no | `external` disables the in-process scheduler; the cron then calls `POST /api/v1/cron/run`. |
| `CRON_SECRET` | with external cron | Secret for the cron endpoint (`x-cron-secret` header or `?token=`). |
| `CORS_ORIGIN` | prod | Comma-separated frontend origins. Empty allows all locally. |
| `PORT` | no | API port (default 5000). |
| `NODE_ENV` | no | `production` or development. |
| `TZ` | prod | Shop timezone, for example `Africa/Tunis`. |

`.env.example` is the template. Real `.env` files are ignored by git.

### Frontend (`frontend/.env.local`)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | Base URL of the backend API, for example `http://localhost:5000` or the Render URL. |

---

## Tests and checks

```bash
npm test                  # 238 unit and regression tests (node --test)
npm run health            # hit the local API health endpoint
npm run health:readonly   # health without write checks
```

Additional scripts (optional, need a running API and database):

- `npm run audit:overlap` — double-booking stress test against the database guard.
- `npm run audit:concurrency`, `npm run audit:status`, `npm run audit:time-guards` —
  concurrency and appointment state checks.
- `npm run audit:authz`, `npm run audit:auth` — authorization and session checks.
- `npm run workday -- --dry-run` — simulate one shop day.
- `node scripts/generate-icons.js`, `node scripts/generate-favicon.js` — rebuild icons.

---

## Deployment

| Part | Platform | Notes |
|---|---|---|
| Frontend | Vercel | Root directory `frontend`, set `NEXT_PUBLIC_API_URL`. |
| Backend | Render | `render.yaml` blueprint, or a web service with `npm install` and `npm start`. Set all backend env vars. |
| Database and storage | Supabase | Schema from `src/migrations/schema.sql`, bucket `avatars`. |
| Schedule | cron-job.org | Call `POST https://<api>/api/v1/cron/run` every minute. Keeps Render awake and sweeps the waiting list. |

Full step-by-step guide: [docs/NEW-SHOP-SETUP.md](docs/NEW-SHOP-SETUP.md).

---

## Rebrand for a new shop

Edit one file: `frontend/src/lib/brand.ts` (name, city, phone, email, services, SEO).
Every page, translation, meta tag and manifest imports from it. Details in
[docs/NEW-SHOP-SETUP.md](docs/NEW-SHOP-SETUP.md).

---

## Notes and limits

- The repository is private. The screenshots use seeded test data, not real clients.
- Some placeholder wording remains in developer scripts: `your-shop-api.onrender.com`
  in `package.json` (`test:deployed` scripts) and `render.yaml` comments. Replace them
  with your own service name before deploying.
- The calendar and dashboard screenshots show the Next.js development indicator (small
  `N` badge); it is not part of the app UI.
- Push notifications were verified on desktop Chrome. Run
  [docs/IPHONE-PUSH-CHECKLIST.md](docs/IPHONE-PUSH-CHECKLIST.md) on a real iPhone before
  launch.
- Root-level `hero-*.html`, `icon-*.html` and `service-icon*.html` files are static
  design mockups used to choose the landing hero and icons. They are not part of the app.

---

## Author

**Chadi Bahri**
GitHub: [@thecopyninja07-source](https://github.com/thecopyninja07-source)
Email: chadibahri44@gmail.com
