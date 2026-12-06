# Probe: search card average_rating / review_count (#103)

Migrations:

- `20261206021032_search_card_review_stats` (initial OUT columns)
- `20261206021728_search_card_review_stats_perf` (review: LATERAL on limited)
- `20261206022009_search_card_review_count_coalesce` (unify review_count 0)

Depends on A26 `search_sort_by_rating` + L2 `v_campground_review_stats`.

## Design

| Concern | Choice |
| --- | --- |
| Columns | `average_rating numeric`, `review_count integer` on list + near |
| Rating sort | Early LEFT JOIN `v_campground_review_stats` for ORDER BY |
| Other sorts | `LEFT JOIN LATERAL` aggregate on `campground_reviews` for limited ids only (`campground_reviews_campground_public_idx`) |
| Nulls | Parks with no public reviews → `average_rating` null, `review_count` 0 (both sorts); cards hide the line |
| Sort | Unchanged A26 (`rating` nulls last; `review_count` secondary) |

## Live smoke (as callers — not postgres)

```sql
BEGIN;
SET LOCAL ROLE anon;
SELECT name, average_rating, review_count
FROM public.search_campgrounds(sort_key := 'name', result_limit := 20);
SELECT name, average_rating, review_count, round(distance_m::numeric) AS distance_m
FROM public.search_campgrounds_near(
  lat := 49.28, lng := -123.12, radius_m := 500000,
  sort_key := 'rating', result_limit := 10
);
ROLLBACK;

BEGIN;
SET LOCAL ROLE authenticated;
SELECT name, average_rating, review_count
FROM public.search_campgrounds(sort_key := 'rating', result_limit := 20);
ROLLBACK;
```

Expect: both roles return the new columns; parks with no public reviews → `average_rating` null and `review_count` 0 (any sort_key); rating sort still succeeds.
