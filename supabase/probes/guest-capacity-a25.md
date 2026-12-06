# A25 guest capacity filter — live probe notes

Migration: `20261206011324_sites_max_guests_a25` (applied live).

## Schema

- `sites.max_guests smallint NOT NULL DEFAULT 6`
- CHECK `guest_count_min()..guest_count_max()` (1..20)

## Demo caps (after seed / migration backfill)

| Park | Site | max_guests |
| --- | --- | --- |
| Gold Creek | A2 | 2 |
| Emerald | E-2 | 4 |
| Gold Creek | A3 | 4 |
| Moraine | B1 | 4 |
| Green Point | GP-8 | 5 |
| most others | … | 6 |
| Emerald | Lac3 | 8 |

## Checks

1. `normalize_campground_site_filter_params(..., guest_count := 5)` →
   `guest_count_norm=5`, `has_site_filters=true`.
2. Same with `NULL` guests → `has_site_filters=false` (no other filters).
3. `campground_matching_site_min_price(..., p_guests := 5)` excludes sites with
   `max_guests < 5` (e.g. Gold Creek A2=2, A3=4).
4. `create_booking` with `p_guests` above site max → `22023` DETAIL
   `over_capacity`, HINT = live `max_guests` text.
5. Out-of-range `p_guests` (e.g. 25) → `22023` DETAIL `invalid_guests`
   (does **not** coerce to NULL).
6. Omitted `p_guests` → no capacity rejection (MVP: same as search).

Review follow-up: `20261206012532_sites_max_guests_a25_review_fix`.

Leave #24 closed; do not use GitHub auto-close keywords.
