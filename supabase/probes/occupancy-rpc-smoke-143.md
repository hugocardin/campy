# Probe: occupancy RPC smoke (#143)

Parked from [#146](https://github.com/hugocardin/campy/pull/146) Cardin review
(`campground_occupancy_by_site` lifetime clamp / edge revenue / grace / fallback
were only checked by hand).

## Harness

| Piece | Path |
| --- | --- |
| SQL | `supabase/tests/occupancy_rpc_smoke.sql` |
| Runner | `scripts/occupancy-rpc-smoke.sh` (`--local` default, `--live` opt-in) |
| Schema fixture | Reuses `supabase/tests/fixtures/search-rpc-smoke/` (+ watermark) |
| npm | `npm run test:occupancy-rpc-smoke` |

The smoke SQL seeds a dedicated park_ops owner + five sites/bookings inside
`BEGIN`…`ROLLBACK` (no durable writes), then calls the DEFINER RPC as
`authenticated` with JWT `sub` = owner.

Asserts:

1. Site created mid-range → capacity from `(created_at UTC date − 1)`
2. Site created after the range → `capacity_site_nights = 0`, `occupancy_rate` NULL
3. Weekend-priced stay crossing the range edge → weighted revenue (not even pro-rate)
4. Grace-day booking (`check_in` = created UTC date − 1) counted + capacity includes that day
5. Edge stay longer than `booking_max_nights()` → even-pro-rate fallback
6. `park_ops required` for non-owner; `authenticated` EXECUTE only (not anon)

## Run

```bash
# Default CI / local gate (PostGIS fixture, no secrets):
npm run test:occupancy-rpc-smoke
# or:
./scripts/occupancy-rpc-smoke.sh --local

# Against local supabase (writable DB_URL from `supabase status`):
./scripts/occupancy-rpc-smoke.sh --live

# Optional dedicated writable URL (not SEARCH_RPC_SMOKE_DATABASE_URL):
DATABASE_URL='postgresql://…' ./scripts/occupancy-rpc-smoke.sh --live
# or:
OCCUPANCY_RPC_SMOKE_DATABASE_URL='postgresql://…' ./scripts/occupancy-rpc-smoke.sh --live
```

Do **not** point `--live` at `SEARCH_RPC_SMOKE_DATABASE_URL` / `search_smoke`
(read-only guest login). Occupancy smoke needs INSERT of park_ops seed rows
inside the rolled-back transaction.

## CI

Job **Occupancy RPC smoke** runs `--local` only (same PostGIS digest pin as
search smoke). No live secret required.
