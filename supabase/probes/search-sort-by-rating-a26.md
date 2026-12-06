# Probe: search sort by rating (A26)

Migrations:

- `20261206013349_search_sort_by_rating_a26` (initial join; live stamp)
- `20261206014156_search_sort_by_rating_a26_review_fix` (interim DEFINER helper)
- `20261206014511_search_sort_by_rating_a26_review_round2` (L2 view + rating-only)

Depends on L2 `#102` @ `41306b2` (`booking_confirmed` stats view, anon-readable).

## Design

| Concern | Choice |
| --- | --- |
| Sort key | `sort_key='rating'` — highest average first |
| Stats | `v_campground_review_stats` (L2-owned; `hidden_at` null + `booking_confirmed`) |
| When | `rating_stats` CTE only when `v_sort = 'rating'` |
| Nulls / ties | `NULLS LAST`, then `review_count DESC`, then name / id |
| Ranking | Plain average intentional A26 MVP (no Bayesian) |
| Cards | Bare sort option intentional; show avg on cards parked |
| i18n | en-CA “Highest rated” / fr-CA “Mieux notés” |

## Live smoke (as callers — not postgres)

```sql
BEGIN;
SET LOCAL ROLE anon;
SELECT name FROM public.search_campgrounds(sort_key := 'rating', result_limit := 20);
SELECT name, round(distance_m::numeric) AS distance_m
FROM public.search_campgrounds_near(
  lat := 49.28, lng := -123.12, radius_m := 500000,
  sort_key := 'rating', result_limit := 10
);
-- near keys smoke
SELECT name FROM public.search_campgrounds_near(
  lat := 49.28, lng := -123.12, radius_m := 500000,
  sort_key := 'distance', result_limit := 3
);
SELECT name FROM public.search_campgrounds_near(
  lat := 49.28, lng := -123.12, radius_m := 500000,
  sort_key := 'price', result_limit := 3
);
ROLLBACK;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT name FROM public.search_campgrounds(sort_key := 'rating', result_limit := 20);
ROLLBACK;
```

Expect: anon + authenticated rating sort succeed with the same public averages.
