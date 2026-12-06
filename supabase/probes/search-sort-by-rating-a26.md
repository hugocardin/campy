# Probe: search sort by rating (A26)

Migration: `20261206020000_search_sort_by_rating_a26`

## Design

| Concern | Choice |
| --- | --- |
| Sort key | `sort_key='rating'` on list + near RPCs (highest average first) |
| Source | `LEFT JOIN v_campground_review_stats` before LIMIT |
| Nulls | Parks with no reviews → `NULLS LAST`, then name, then id |
| Near | Same rating CASE; secondary distance for non-distance sorts (unchanged) |
| App | `CAMPGROUND_SORT_KEYS` + guest sort select (en-CA / fr-CA) |

## Side fix (near guest_count)

Live `search_campgrounds_near` omitted `guest_count` on normalize and dropped
`guest_count_norm` from `base`, so every near call failed
(`column b.guest_count_norm does not exist`). A26 restores both.

## Live smoke

```sql
-- List: rating order (nulls last). Without reviews every park shares NULL → name order.
SELECT name
FROM search_campgrounds(sort_key := 'rating', result_limit := 20);

-- Near: rating + distance secondary
SELECT name, round(distance_m::numeric) AS distance_m
FROM search_campgrounds_near(
  lat := 49.28, lng := -123.12, radius_m := 500000,
  sort_key := 'rating', result_limit := 10
);

-- Near regression: distance still works after guest_count_norm repair
SELECT name, round(distance_m::numeric) AS distance_m
FROM search_campgrounds_near(
  lat := 49.28, lng := -123.12, radius_m := 500000,
  sort_key := 'distance', result_limit := 5
);
```

Expect: rating calls succeed; no-review catalog → alphabetical among nulls;
near distance returns rows again.
