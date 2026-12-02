# Probe: search guest count + per-person pricing (A23 / #24 §2)

Migrations: `20261201211500_search_guest_count_a23`, `20261202040921_search_guest_count_a23_review_fix`

## Behavior

| Surface | Guests omitted | Guests set (1–20) |
| --- | --- | --- |
| maxPrice / price sort / cards | A22 pricing (ignore per-person) | After weekend/season (or on base if undated): `+ max(0, guests − included) × amount` |
| `create_booking` total | A22 unless site has usable per-person → `guests_required` | Same surcharge via `p_guests`; stores `bookings.guest_count` |
| Site capacity | n/a | **Not filtered** (no `max_occupancy` column); guests alone does **not** set `has_site_filters` |

Keys: `perPerson` → `per_person` → `per-person` (first *usable* amount). Missing/invalid `included` defaults to **0**; huge `included` clamped to `guest_count_max()`.

URL: `guests=` optional on search; do **not** default to `1`. Book requires guests when rules have per-person.

Over-cap surcharge **clamps** to 100000 (does not drop / undercharge).

## SQL smoke (live)

```sql
SELECT public.guest_count_min(), public.guest_count_max(); -- 1, 20

SELECT public.site_price_for_night(
  40, '{"perPerson":{"amount":10,"included":2}}'::jsonb, DATE '2030-06-05', NULL
); -- 40

SELECT public.site_price_for_night(
  40, '{"perPerson":{"amount":10,"included":2}}'::jsonb, DATE '2030-06-05', 4
); -- 60

-- Alias fallthrough + clamp included
SELECT public.site_price_for_night(
  40, '{"perPerson":{"amount":0},"per_person":{"amount":5}}'::jsonb, DATE '2030-06-05', 2
); -- 50
SELECT public.site_price_for_night(
  40, '{"perPerson":{"amount":5,"included":1e10}}'::jsonb, DATE '2030-06-05', 2
); -- 40

SELECT public.site_effective_nightly_price(
  40, '{"perPerson":{"amount":10,"included":2}}'::jsonb, NULL, NULL, 4
); -- 60 (undated: per-person on base only)

SELECT (SELECT has_site_filters
  FROM public.normalize_campground_site_filter_params(
    NULL,false,false,NULL,NULL,NULL,NULL,NULL,NULL,NULL,4)); -- false
```

## App

- Search → detail → book: carry `checkIn` / `lastNight` / `guests`.
- Book: required guests when `pricingRulesHavePerPerson`.
- TS: `lib/site-effective-price.ts` + `lib/guest-count.ts` (`normalizeGuestCount`).
