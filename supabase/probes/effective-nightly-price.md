# Probe: effective nightly price (#24 / A22)

Migrations:

- `20261201203955_effective_nightly_price`
- `20261201205043_effective_nightly_price_review_fix` (#95 review)

## Design

| Surface | Without dates | With `check_in` / `check_out` |
| --- | --- | --- |
| maxPrice / price sort / card min | `price_per_night_base` | avg of `site_price_for_night` (weekend Fri/Sat + season MM-DD) |
| `create_booking` total | n/a (always has dates) | `site_stay_total_price` |
| per-person rules | ignored | ignored until **A23** guest-count |

TS mirror: `lib/site-effective-price.ts` (cents rounding, numeric strings, leap day, seasons null fallthrough, rule bounds).

Guards: stay windows > `booking_max_nights()` → NULL; nightly after rules must be in `(0, 100000]`.

## SQL smoke

```sql
SELECT public.site_price_for_night(
  30.06, '{"weekend":{"multiplier":1.25}}'::jsonb, DATE '2030-06-07'
); -- 37.58 (numeric half-up)

SELECT public.site_price_for_night(
  40,
  '{"seasons":[{"start":"06-01","end":"08-31","multiplier":0},{"start":"07-01","end":"07-31","amount":80}]}'::jsonb,
  DATE '2030-07-15'
); -- 80 (skip unusable season)

SELECT public.site_stay_total_price(
  40, '{}'::jsonb, DATE '0001-01-01', DATE '9999-12-31'
); -- NULL (DoS cap)

SELECT public.site_effective_nightly_price(
  40, '{"weekend":{"multiplier":1.5}}'::jsonb,
  DATE '2030-06-07', DATE '2030-06-10'
); -- 53.33
```

## App

- Search max-price hint documents dated vs base behavior.
- Book page keeps listed base + shows “average for your dates” when rules change the avg.
- `weekend.amount` replaces season for Fri/Sat (documented in admin hints).
