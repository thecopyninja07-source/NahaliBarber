# 🛡️ Appointment Overlap Guard — migration & rollback

> **What this is:** the database-level constraint that stops one barber from
> being booked for two appointments whose times overlap. This file is the
> runbook for applying it (normally automatic) and for undoing it.

## Why it exists

`idx_appointments_slot_unique` only refuses an **identical** start time. Two
requests for different start times whose windows overlap (10:00–11:00 and
10:30–11:30) each passed every "is this slot free?" read and both got written —
a real double-booking race. Availability is read *before* the write in every
booking path, so no amount of care in the route code can close the window. The
database has to be the one that decides.

The guard is an **exclusion constraint**: one index that says "same barber AND
overlapping time window → refused", enforced by PostgreSQL itself.

## The migration (what to run on Supabase)

Run in the Supabase **SQL Editor** (or any SQL client connected as the project
owner):

```sql
-- Gives GiST indexes the `=` operator for uuid columns.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Refuses two live appointments for the same barber whose windows overlap.
-- Half-open ranges: 10:00–11:00 then 11:00–12:00 is still sellable.
-- Only pending/confirmed rows are guarded; holds (waiting_offer, walkin_hold)
-- are pending rows, so they block too. Cancelled rows free the slot again;
-- completed rows are history and may overlap each other from before the guard.
ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (
    barber_id WITH =,
    tsrange(date + time, date + time + duration_minutes * interval '1 minute') WITH &&
  ) WHERE (status IN ('pending', 'confirmed'));
```

Both statements need the `postgres` (project owner) role — verified working on
Supabase; `btree_gist` is available there.

### It is applied automatically

The backend applies exactly this SQL on every boot, in its own transaction, in
[src/config/database.js](../../src/config/database.js) (`runMigrations()`).
It is idempotent (`IF NOT EXISTS` / a `DO $$` existence check), so restarting
never duplicates anything. **A fresh Supabase project therefore gets the guard
on the first backend boot** — you only need the SQL above by hand if you want
it in place *before* the new code is deployed, or if you are repairing a
database where the migration failed.

The migration is deliberately best-effort: if the extension or constraint
cannot be created, the app logs `❌ Overlap guard migration failed: …` **and
still boots** (with the old unique-index-only protection). That is why the
status is also visible in `/health` — see below — instead of only in the boot
log.

### Check for existing overlaps before applying

Adding the constraint fails if the table already contains overlapping
`pending`/`confirmed` rows. Find them with:

```sql
SELECT a.id AS id_a, b.id AS id_b, a.barber_id, a.date, a.time AS time_a,
       a.duration_minutes AS dur_a, b.time AS time_b
FROM appointments a
JOIN appointments b
  ON a.barber_id = b.barber_id
 AND a.id < b.id
 AND a.status IN ('pending', 'confirmed')
 AND b.status IN ('pending', 'confirmed')
 AND tsrange(a.date + a.time, a.date + a.time + a.duration_minutes * interval '1 minute')
  && tsrange(b.date + b.time, b.date + b.time + b.duration_minutes * interval '1 minute');
```

Resolve any rows it returns (reschedule or cancel one of each pair) before
applying the constraint by hand. The automatic boot migration will **skip the
constraint and log a failure** until this query returns nothing.

## Verifying it is active

`GET /health` reports it — the constraint name and whether it was found:

```json
{
  "status": "healthy",
  "overlapGuard": {
    "status": "active",
    "constraint": "appointments_no_overlap",
    "extension": "btree_gist",
    "extensionInstalled": true
  }
}
```

- `"active"` — the constraint exists on this database; the guard is enforced.
- `"missing"` — the guard is **not** enforced; overlapping double-bookings can
  be written again. The overall `status` also becomes `"degraded"` (the HTTP
  code stays 200 — Render's health check only requires a 2xx — so the service
  is not restarted; inspect the body).
- `"unknown"` — the catalog query itself failed (reported with an `error`); the
  database answered `SELECT 1`, so this is unusual but not fatal.

Directly in SQL:

```sql
SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conname = 'appointments_no_overlap';
```

One row, `convalidated = true`, and a definition mentioning `EXCLUDE USING
gist` means the guard is in place.

## Rollback

**Step 1 — remove the constraint.** In the Supabase SQL Editor:

```sql
ALTER TABLE appointments DROP CONSTRAINT appointments_no_overlap;
```

This is the complete rollback; it touches no appointment data and takes effect
immediately for new writes.

**Step 2 — leave `btree_gist` alone.** Do *not* run
`DROP EXTENSION btree_gist` unless you are sure nothing else uses it. Without
`CASCADE` it fails while the constraint still depends on it, and with `CASCADE`
it would silently drop every dependent constraint or index. The extension is
tiny and harmless when unused.

**Step 3 — redeploy the previous backend revision if needed.** With the
constraint gone, the deployed code still behaves correctly (booking simply
falls back to the old protections). No code change is required for the
rollback itself.

### Deploy-order caveat

The guard and the API code that understands it were built together:

| Database has guard | Code handles `23P01` | Result |
|---|---|---|
| ✅ | ✅ (current) | Overlap loses the race → **409** with the normal slot-conflict message |
| ✅ | ❌ (old revision) | Overlap still cannot be written, but the error surfaces as a **500** instead of a 409 |
| ❌ | ✅ | App works, but the overlap race is unprotected; `/health` reports `degraded` |
| ❌ | ❌ | The original (pre-fix) behaviour |

So if you apply the constraint by hand *ahead of* deploying the new code, do it
as close to the deploy as possible: during the gap, a rare racing booking gets
an ugly 500 (it is still refused, never double-booked). Rolling back the
constraint at any time is safe for every code revision.

## Related

- The overlap-storm audit: `npm run audit:overlap` (4 storms + rolled-back
  boundary checks; expects `appointments_no_overlap` to be active).
- Error mapping: `src/utils/dbErrors.js` (`23P01` → 409), used by the booking
  and reschedule paths.
- New-shop setup: [NEW-SHOP-SETUP.md](./NEW-SHOP-SETUP.md).
