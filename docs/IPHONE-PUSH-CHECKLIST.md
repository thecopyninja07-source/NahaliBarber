# 🍎 iPhone Push Notification Checklist

> **Run this on a real iPhone before launch.** Push has been proven end-to-end on
> desktop Chrome (`scripts/__push-e2e.js`), but never on a physical iPhone. iOS is
> the strictest platform here — it refuses push entirely unless a set of conditions
> is met — so "it worked on the laptop" is not evidence.

---

## ⚠️ Read first: how to reach the app from the phone

**Push only works on a secure origin (`https://`).** That rules out the usual
`npm run dev` on `http://192.168.x.x:3000` — iOS will not even register a service
worker for push there, so the enable button can never succeed.

Use one of:

- the **deployed HTTPS URL** (staging or production) — simplest, and closest to launch;
- a tunnel that serves HTTPS (ngrok, Cloudflare Tunnel) pointed at the local dev server.

| What | Where to get it |
|---|---|
| App URL (HTTPS with a padlock) | the deployed frontend |
| API URL the frontend points at | `NEXT_PUBLIC_API_URL` — must also be HTTPS |
| Test account | any demo account, password `test1234` |
| iPhone | **iOS 16.4 or newer** — Settings → General → About → Software Version |

> If the frontend and backend are on **different** hosts, both must be HTTPS.
> The phone cannot talk to a `http://` API from an HTTPS page (mixed content).

### Fill this in before you start

```
Tester:            ______________________
Date:              ______________________
Device:            ______________________   (e.g. iPhone 13)
iOS version:       ______________________   (must be >= 16.4)
App URL:           ______________________
Commit / build:    ______________________
Account used:      ______________________   (email)
```

---

## How to fire a test push

Any push you can trigger deterministically is fine, but the test endpoint is the
one that doesn't depend on bookings or the reminder sweep.

The push always goes to **the account that owns the token**, so the phone must be
signed in as that same account.

```bash
# 1) Get a token for the SAME account that is signed in on the phone
TOKEN=$(curl -s -X POST "https://YOUR-API/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"karim@test.tn","password":"test1234"}' | jq -r .data.token)

# 2) Send a push to that account's subscribed devices
curl -s -X POST "https://YOUR-API/api/push/test" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"iPhone test","body":"If you can read this, push works","url":"/client/appointments"}'
```

Omit `title`/`body` to instead send the app's localized default (`push.test`).

**Cross-check the server log** after sending — this is the fastest way to tell a
delivery problem from a subscription problem:

| Log line | Meaning |
|---|---|
| `📤 Push notification sent: 1 delivered, 0 failed` | The server reached Apple's push service. A missing banner is a *device* issue. |
| `📭 No push subscriptions found for user …` | The phone never registered. Go back to Part B. |
| `❌ Push send error: … 410` | Subscription expired; the server removes it automatically. Re-enable on the phone. |

---

## Part A — Install to the Home Screen

- [ ] **A1.** Open the app URL in **Safari**. (Safari is the reference path — the
      Share → Add to Home Screen flow below is its. Recent iOS also lets Chrome/Edge
      add web apps, but test the Safari route first.)
- [ ] **A2.** Tap the **Share** button (square with an up arrow).
- [ ] **A3.** Scroll the sheet and tap **Add to Home Screen** → **Add**.
- [ ] **A4.** Confirm an icon now sits on the Home Screen with the shop's name (not "Safari").
- [ ] **A5.** **Close Safari**, then launch the app **from the Home Screen icon**.
- [ ] **A6.** Confirm it opens **standalone** — no address bar, no Safari toolbar.
- [ ] **A7.** Sign in inside the installed app.

> A6 matters: if there's still an address bar, it is a Safari tab, and push will
> never work. Re-do A2–A3.

**Record:** install worked? ☐ Yes ☐ No  Icon correct? ☐ Yes ☐ No

---

## Part B — Enable notifications

- [ ] **B1.** Tap the **🔔 bell** (top-right; **top-left** in Arabic/RTL).
- [ ] **B2.** Confirm the panel opens with **"Notifications"** as its title.
- [ ] **B3.** Tap **"Enable Notifications"**.
- [ ] **B4.** iOS shows a permission dialog → tap **Allow**.
- [ ] **B5.** Confirm the panel now reads **"✅ Notifications enabled!"** and the
      footer shows a green **"Notifications On"**.

**Record:** permission dialog appeared? ☐ Yes ☐ No  Result: ☐ On ☐ Error

- [ ] **B6.** **Persistence check** — swipe the app away (force close), reopen it
      from the Home Screen, reopen the bell. It should **still** say "Notifications On"
      without being asked again.
- [ ] **B7.** **Account check** — while the phone holds the subscription, sign in as a
      *different* account and send a push to the first account. It must **not** arrive
      on this phone (a browser's push endpoint belongs to one account at a time).

---

## Part C — Receive a push

Send a push using the command above, with the app **closed** (swiped away).

- [ ] **C1.** Trigger the push.
- [ ] **C2.** A banner appears on the lock screen / Home Screen.
- [ ] **C3.** The banner shows the correct **title** and **body**.
- [ ] **C4.** The app icon is the shop's icon, not a generic Safari glyph.
- [ ] **C5.** A **sound** plays (the iOS system sound — a custom sound file is not
      supported by Apple; see "Known iOS behaviours").
- [ ] **C6.** The notification is still in **Notification Centre** after the banner
      disappears (swipe down from the top).
- [ ] **C7.** Repeat with the app **open in the foreground** — check Notification
      Centre, since iOS may choose not to banner over a foreground app.

**Record:** banner ☐ Yes ☐ No · title/body correct ☐ Yes ☐ No · icon ☐ Yes ☐ No · sound ☐ Yes ☐ No

---

## Part D — Tap-through

- [ ] **D1.** Tap the notification **body**. The app opens.
- [ ] **D2.** It lands on the **right screen** (the `url` you sent, e.g. a test with
      `"url":"/client/appointments"` must open the appointments page).
- [ ] **D3.** With the app already open, tap a notification → the existing window is
      **reused and navigated**, not duplicated.
- [ ] **D4.** Send a push with the app fully closed → tapping it launches the app
      **and** navigates to the target (not just the Home screen).
- [ ] **D5.** Confirm **no action buttons** are expected — see below.

---

## Part E — Failure cases (the app must explain these, not just fail)

Each case should show a **red or amber card inside the bell panel** explaining the
problem. Record the exact wording you see.

- [ ] **E1. Plain Safari tab (not installed).** Open the URL in Safari (do **not**
      add to Home Screen) and open the bell. Expected:
      *"Add {BRAND} to your Home Screen first — On iPhone, notifications only work
      from the installed app…"*  (`{BRAND}` is replaced by the shop's name)
      → If instead you see *"This browser can't show notifications"*, that's a **bug**
      in the diagnostic ordering — report it.
- [ ] **E2. Permission blocked.** Enable once, then iOS Settings → Safari → (the app)
      → turn Notifications **off** (or use the site settings). Reopen the bell. Expected:
      *"Notifications are blocked for this site — Tap the padlock… set Notifications to
      'Allow', then try again."*
- [ ] **E3. In-app browser.** Open the link from **WhatsApp / Facebook / Instagram**
      and open the bell. Expected: *"You're in an in-app browser — … choose 'Open in
      browser', then enable them here."*
- [ ] **E4. Old iOS (only if a device with iOS < 16.4 is available).** Expected:
      *"Your iPhone software is too old for notifications — Web notifications need
      iOS 16.4 or newer…"*
- [ ] **E5. Enabling must never hang.** In every case above, tapping
      **"Enable Notifications"** must leave the button **clickable and not spinning**,
      with the card still shown. A button stuck on "Enabling…" is a **bug**.
- [ ] **E6. Offline.** Turn on Airplane Mode, open the bell, tap Enable. Expected: a
      clear message (network / not supported) — **never** a permanent spinner.

---

## Part F — Language check

Notifications are sent in the recipient's saved language (`users.locale`), so a
French or Arabic user must not get English.

- [ ] **F1.** Set the app language (top bar), reopen the bell, and confirm the
      notification panel text is in that language.
- [ ] **F2.** Send a push (omit `title`/`body` to use the localized default) and
      confirm the notification text is in that language.
- [ ] **F3.** Confirm **Arabic renders right-to-left** and the bell moved to the
      left side.

**Record:** EN ☐ ok ☐ bad · FR ☐ ok ☐ bad · AR ☐ ok ☐ bad

---

## Known iOS behaviours — do **not** file these as bugs

- **No custom notification sound.** Apple plays the system sound and ignores any
  `sound` file in the payload. (Android/desktop behave the same way; this is why the
  worker no longer sends one.)
- **No View / Dismiss buttons.** iOS doesn't implement notification actions — those
  buttons appear on **Android/desktop Chrome only**. On iOS the notification is plain
  and tapping it opens the target page.
- **Force-closing can reset things.** Some iOS versions drop the permission back to
  "default" or stop delivery after the app is force-closed. If pushes go quiet,
  reopen the app; if the permission reset, tap Enable again. This is an Apple
  behaviour, not a server fault — record it, but don't treat it as a failed test.
- **Delivery is not instant.** iOS batches background pushes and may delay or
  coalesce them. "It arrived 30 seconds late" is not a bug; "it never arrived and the
  log says `1 delivered`" is worth reporting.
- **Foreground notifications may not banner.** Check Notification Centre instead.

---

## Results summary

| # | Step | Result | Notes / exact wording seen |
|---|---|---|---|
| A6 | Opens standalone (no address bar) | ☐ pass ☐ fail | |
| B4 | Permission dialog appeared | ☐ pass ☐ fail | |
| B5 | Panel shows "Notifications On" | ☐ pass ☐ fail | |
| B6 | Survives force-close + reopen | ☐ pass ☐ fail | |
| B7 | Other account's push does not arrive | ☐ pass ☐ fail | |
| C2–C6 | Banner, text, icon, sound, Notification Centre | ☐ pass ☐ fail | |
| D2 | Tap opens the correct screen | ☐ pass ☐ fail | |
| D3 | Existing app window reused | ☐ pass ☐ fail | |
| E1 | Safari tab → "Add to Home Screen" guidance | ☐ pass ☐ fail | |
| E2 | Blocked permission → reset guidance | ☐ pass ☐ fail | |
| E3 | In-app browser → "Open in browser" guidance | ☐ pass ☐ fail | |
| E4 | iOS < 16.4 → "update iOS" guidance | ☐ pass ☐ n/a | |
| E5/E6 | Enable never hangs | ☐ pass ☐ fail | |
| F1–F3 | EN / FR / AR, with RTL | ☐ pass ☐ fail | |

**Overall:** ☐ Ready to launch ☐ Blocking issues found

---

## What to capture when something fails

1. Device + exact **iOS version**.
2. Which part/step failed, and the **exact text** shown in the panel.
3. A screenshot (especially of the notification, or of a stuck button).
4. The **server log lines** around the `📤` / `📭` / `❌` entries at that time.
5. Whether the app was **foreground, background, or closed** at the time.

## Related files

- `frontend/public/sw.js` — the service worker that receives and shows the push.
- `frontend/src/lib/pushDiagnostics.ts` — the logic behind every message in Part E.
- `frontend/src/components/PushNotificationManager.tsx` — the bell, panel and Enable flow.
- `scripts/__push-e2e.js` — the automated desktop proof (run it if you suspect a
  server-side regression before blaming the phone).
