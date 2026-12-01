# Probe: search guest count + per-person pricing (A23 / #24 §2)

Migration: `20261201211500_search_guest_count_a23`

## Behavior

| Surface | Guests omitted | Guests set (1–20) |
| --- | --- | --- |
| maxPrice / price sort / cards | A22 pricing (ignore per-person) | After weekend/season (or on base if undated): `+ max(0, guests − included) × amount` |
| `create_booking` total | Same as A22 | Same surcharge via `p_guests` |
| Site capacity | n/a | **Not filtered** (no `max_occupancy` column) |

Keys: `perPerson` → `per_person` → `per-person`. Missing/invalid `included` defaults to **0**.

URL: `guests=` optional; do **not** default to `1`.

## SQL smoke (live)

```sql
SELECT public.site_price_for_night(
  40, '{"perPerson":{"amount":10,"included":2}}'::jsonb, DATE '2030-06-05', NULL
); -- 40

SELECT public.site_price_for_night(
  40, '{"perPerson":{"amount":10,"included":2}}'::jsonb, DATE '2030-06-05', 4
); -- 60

SELECT public.site_effective_nightly_price(
  40, '{"perPerson":{"amount":10,"included":2}}'::jsonb, NULL, NULL, 4
); -- 60 (undated: per-person on base only)

SELECT public.site_effective_nightly_price(
  40,
  '{"weekend":{"multiplier":1.5},"perPerson":{"amount":10,"included":2}}'::jsonb,
  DATE '2030-06-07', DATE '2030-06-10', 4
); -- 73.33
```

## App

- Search + book: `guests` control; keep in URL with checkIn/lastNight.
- TS mirror: `lib/site-effective-price.ts` + `lib/guest-count.ts`.
