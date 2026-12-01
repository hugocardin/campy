# Probe: effective nightly price (#24 / A22)

Migration: `20261201203955_effective_nightly_price`

## Design

| Surface | Without dates | With `check_in` / `check_out` |
| --- | --- | --- |
| maxPrice / price sort / card min | `price_per_night_base` | avg of `site_price_for_night` (weekend Fri/Sat + season MM-DD) |
| `create_booking` total | n/a (always has dates) | `site_stay_total_price` |
| per-person rules | ignored | ignored until **A23** guest-count |

TS mirror: `lib/site-effective-price.ts`.

## SQL smoke (service role or SQL editor)

```sql
SELECT public.site_price_for_night(
  40,
  '{"weekend":{"multiplier":1.5}}'::jsonb,
  DATE '2030-06-07'  -- Friday
); -- 60

SELECT public.site_effective_nightly_price(
  40,
  '{"weekend":{"multiplier":1.5}}'::jsonb,
  DATE '2030-06-07',
  DATE '2030-06-10'
); -- 53.33  (60+60+40)/3

-- Undated search path still returns base mins:
SELECT name, min_price_per_night
FROM search_campgrounds(sort_key := 'price', result_limit := 5);
```

## App

- Search max-price hint documents dated vs base behavior.
- Book page estimate uses the same rules object the RPC charges.
