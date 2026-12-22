# Nahali Coiff — Frontend

Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS v4 frontend for the
Nahali Coiff barber shop booking platform.

For the full project description, setup guide, environment variables and screenshots,
read the root [README.md](../README.md).

## Quick start

```bash
npm install
echo "NEXT_PUBLIC_API_URL=http://localhost:5000" > .env.local
npm run dev
```

Open http://localhost:3000. The backend must run on the URL in `NEXT_PUBLIC_API_URL`.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server with hot reload. |
| `npm run build` | Production build. |
| `npm start` | Serve the production build. |
| `npm run lint` | ESLint checks. |

## Main folders

- `src/app/` — pages: `(auth)` login and register, `client/`, `barber/`, `owner/`.
- `src/components/` — shared UI components.
- `src/lib/` — brand config (`brand.ts`), i18n (EN, FR, AR), SSE hook, helpers.
- `public/` — icons, sounds, service worker and offline page.
