# 🚀 New Shop Setup Guide

> **Read this file first when setting up this app for a new barber shop client.**

## What this app is

A **PWA barber shop booking platform** with 3 roles:
- **Client** — books appointments, joins waiting list, messages barbers
- **Barber** — manages calendar, confirms/completes appointments, walk-in bump
- **Owner** — manages barbers, clients, services, settings, analytics

### Key features
- Real-time booking with slot management
- Waiting list with auto-offer when slots free up
- Walk-in bump (barber can move walk-ins into freed slots)
- Self-bump (clients can join waiting list to get a better time)
- In-app notifications + push notifications
- SSE realtime updates (no page refresh needed)
- Loyalty rewards + credibility scoring
- Multi-language (English, French, Arabic)
- PWA installable on mobile/desktop

### Tech stack
- **Frontend:** Next.js 16, Tailwind CSS v4, TypeScript
- **Backend:** Express.js, Node.js
- **Database:** PostgreSQL (Supabase)
- **Storage:** Supabase Storage (avatars)
- **Hosting:** Vercel (frontend) + Render (backend)
- **Cron:** cron-job.org (waiting list sweep every 1 min)

---

## 🔧 Setup Steps

### Step 1: Brand the app
Edit **one file only**: `frontend/src/lib/brand.ts`

```ts
export const BRAND = {
  name: "New Shop Name",
  shortName: "ShortName",
  tagline: "Barber Shop & Grooming",
  city: "CityName",
  region: "Region",
  country: "TN",
  streetAddress: "123 Street Name",
  postalCode: "0000",
  phone: "+216 XX XXX XXX",
  email: "contact@newshop.com",
  // Who the shop owner emails to have their ACCOUNT closed — put YOUR address
  // here when you deploy for a client. Owner accounts can't be deleted from the
  // console (the API refuses it by design, since the owner account holds all the
  // shop's data), so the console offers an account-deletion REQUEST instead.
  supportEmail: "you@youragency.com",
  keywords: ["keyword1", "keyword2", ...],
  services: ["Haircut", "Beard trim", "Shave"],
  social: { facebook: "", instagram: "" },
};
```

Everything updates automatically: landing page, login, register, sidebar, SEO, manifest, all 3 languages.

> **`supportEmail` matters.** The owner console's Danger Zone has a
> "Request account deletion" action that opens a prefilled email to this
> address. If it's left as the shop's own address, the owner ends up emailing
> themselves — set it to the deployer's address.

### Step 2: Replace icons
Replace these files in `frontend/public/`:
- `app-icon.png` (512x512)
- `icon-192.png` (192x192)
- `icon-512.png` (512x512)
- `apple-touch-icon.png`

Then rebuild the browser-tab icon from the new logo. It lives in
`frontend/src/app/favicon.ico` — the path Next.js serves — and is generated
from `icon-512.png` so the tab can never drift from the home-screen icon:

```
node scripts/generate-favicon.js
```

### Step 3: Create Supabase project
1. Go to supabase.com → New project
2. Run `src/migrations/schema.sql` in the SQL editor
3. Create a Storage bucket called `avatars` (public)
4. Copy these from the dashboard:
   - Project URL
   - Service role key
   - Database connection string

> **Overlap guard:** the double-booking guard (`btree_gist` + the
> `appointments_no_overlap` constraint) is applied automatically on the first
> backend boot. `GET /health` reports whether it is active. To apply it by hand
> or roll it back, follow [OVERLAP-GUARD.md](./OVERLAP-GUARD.md).

### Step 4: Set environment variables

**Backend `.env`:**
```
DATABASE_URL=postgresql://postgres:xxx@xxx.supabase.co:5432/postgres
SUPABASE_URL=https://xxx.supabase.co
SUPABASE_SERVICE_KEY=eyJxxx...
VAPID_PUBLIC_KEY=xxx
VAPID_PRIVATE_KEY=xxx
VAPID_EMAIL=mailto:contact@newshop.com
OWNER_SECRET=choose-a-secret-here
RUN_CRON=external
# Optional: how long a quiet error group stays "active" on the Owner Error page (hours, default 24)
# ERROR_ACTIVE_WINDOW_HOURS=24
PORT=5000
```

**Frontend `frontend/.env.local`:**
```
NEXT_PUBLIC_API_URL=https://your-render-url.onrender.com
```

### Step 5: Deploy

1. **Push to GitHub** (new repo)
2. **Render:** New web service
   - Build command: `npm install`
   - Start command: `node server.js`
   - Set all env vars
3. **Vercel:** New project
   - Root directory: `frontend`
   - Set `NEXT_PUBLIC_API_URL`
4. **cron-job.org:** New job
   - URL: `https://your-render-url/api/v1/cron/run`
   - Schedule: every 1 minute

### Step 6: First-time setup
1. Go to `your-vercel-url/register`
2. Register as **Owner** (use the `OWNER_SECRET`)
3. Go to Owner Settings → fill in shop details
4. Create barber accounts (register → owner promotes them)
5. Add services with prices
6. Set working hours for each barber

---

## 📁 Project structure

```
├── frontend/                 # Next.js frontend
│   ├── src/
│   │   ├── app/             # Pages (routes)
│   │   │   ├── (auth)/      # Login, Register
│   │   │   ├── client/      # Client dashboard
│   │   │   ├── barber/      # Barber dashboard
│   │   │   └── owner/       # Owner dashboard
│   │   ├── components/      # Shared components
│   │   ├── lib/
│   │   │   ├── brand.ts     # 🔧 BRAND CONFIG (change this!)
│   │   │   ├── i18n.tsx     # Translations system
│   │   │   ├── seo.ts       # SEO (imports from brand.ts)
│   │   │   └── useRealtime.ts # SSE realtime hook
│   │   └── lib/i18n/translations/ # EN, FR, AR
│   └── public/              # Icons, sounds
├── src/
│   ├── routes/              # API routes
│   ├── services/            # Business logic
│   │   ├── waitingListService.js  # Waiting list engine
│   │   ├── notify.js        # Notification sender
│   │   ├── realtime.js      # SSE hub
│   │   └── reminderService.js     # Appointment reminders
│   ├── migrations/schema.sql # Database schema
│   └── config/database.js   # DB connection
├── server.js                # Express server entry
├── test-wl-final.js         # Waiting list E2E tests
├── test-wl-served.js        # Served-client guard tests
└── test-wl-stress.js        # Concurrency stress tests
```

---

## 🧪 Running tests

```bash
# All waiting list tests (should all pass)
node test-wl-final.js        # 35 checks
node test-wl-served.js       # 25 checks
node test-wl-stress.js       # 162 checks

# Production walkthrough
node scripts/prod-walkthrough-v2.js
```

---

## ⚠️ Important notes

- The waiting list engine runs via cron-job.org (every 1 min). If the cron stops, offers stop auto-expiring.
- Avatars are stored in Supabase Storage, not locally (Render's filesystem is ephemeral).
- The app uses SSE for realtime — no WebSocket server needed.
- Push notifications require VAPID keys (generate at https://web-push-codelab.glitch.me/).
- The `OWNER_SECRET` env var controls who can register as an owner. Keep it secret.
