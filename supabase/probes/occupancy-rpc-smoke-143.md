# Probe: occupancy RPC smoke (#143)

Parked from [#146](https://github.com/hugocardin/campy/pull/146) Cardin review
(`campground_occupancy_by_site` lifetime clamp / edge revenue / grace / fallback
were only checked by hand). Harness in [#148](https://github.com/hugocardin/campy/pull/148).

## Harness

| Piece | Path |
| --- | --- |
| SQL | `supabase/tests/occupancy_rpc_smoke.sql` |
| Runner | `scripts/occupancy-rpc-smoke.sh` (`--local` default, `--live` opt-in) |
| Shared boot | `scripts/lib/rpc-smoke-fixture.sh` (also used by search smoke) |
| Schema fixture | Reuses `supabase/tests/fixtures/search-rpc-smoke/` (+ watermark) |
| npm | `npm run test:occupancy-rpc-smoke` |

The smoke SQL seeds a dedicated park_ops owner + sites/bookings inside
`BEGIN`…`ROLLBACK` (no durable writes), then calls the DEFINER RPC as
`authenticated` with JWT `sub` = owner (also probes support admin).

Asserts:

1. Mid-range create under `America/Vancouver` → capacity from UTC date − 1 (17)
2. After-range boundaries: `created_at = p_to + 1 day` → 0/NULL; `= p_to` → 1
3. Weekend edge stay scaled to stored `total_price` (≠ helper overlap, ≠ even pro-rate)
4. Grace-day booking + fully-inside stays use stored total even when ≠ current base
5. Edge stay longer than `booking_max_nights()` → even-pro-rate fallback
6. Live pending counted; expired pending excluded; cancelled ignored; edge block nights
7. Exact `occupancy_rate` values; exactly 10 distinct site rows
8. Anon EXECUTE denied; stranger / soft-deleted owner → `park_ops required`;
   support admin allowed; invalid range `22023`; unknown park `P0002` (admin)
9. `create_booking` persists `price_base_snapshot` + `pricing_rules_snapshot` (#149)
10. Edge revenue frozen after site base/rules flatten (snapshot path)
11. NULL-snapshot edge row falls back to current site (reweights on flatten)

## Run

```bash
# Default CI / local gate (PostGIS fixture, no secrets):
npm run test:occupancy-rpc-smoke
# or:
./scripts/occupancy-rpc-smoke.sh --local

# Against local supabase (writable DB_URL from `supabase status`):
./scripts/occupancy-rpc-smoke.sh --live

# Dedicated writable URL (preferred over generic DATABASE_URL):
OCCUPANCY_RPC_SMOKE_DATABASE_URL='postgresql://…' ./scripts/occupancy-rpc-smoke.sh --live

# Generic DATABASE_URL / remote host require explicit opt-in:
DATABASE_URL='…' ./scripts/occupancy-rpc-smoke.sh --live --allow-database-url --allow-remote
```

Do **not** point `--live` at `SEARCH_RPC_SMOKE_DATABASE_URL` / `search_smoke`
(read-only guest login). Occupancy smoke needs INSERT of park_ops seed rows
inside the rolled-back transaction.

## CI

Job **Occupancy RPC smoke** runs `--local` only (same PostGIS digest pin as
search smoke). No live secret required.
