-- #149 Cardin follow-up (prior snapshot migration already applied live).
-- 1) Backfill NULL snapshots from current site base/rules so legacy rows stop
--    reweighting on future price edits (values are freeze-from-now, not true
--    book-time — documented on the columns).
-- 2) Document: site_price_for_night / site_stay_total_price changes must stay
--    backward-compatible with stored pricing_rules_snapshot shapes.
-- Idempotent. Does not amend 20261211223057.

BEGIN;

UPDATE public.bookings AS b
SET
  price_base_snapshot = s.price_per_night_base,
  pricing_rules_snapshot = coalesce(s.pricing_rules, '{}'::jsonb)
FROM public.sites AS s
WHERE s.id = b.site_id
  AND b.price_base_snapshot IS NULL
  AND s.price_per_night_base IS NOT NULL
  AND s.price_per_night_base >= 0;

COMMENT ON COLUMN public.bookings.price_base_snapshot IS
  'Site price_per_night_base at create_booking (#143/#149). With '
  'pricing_rules_snapshot + guest_count feeds site_stay_total_price for '
  'occupancy edge attribution. Pre-snapshot rows were backfilled once from '
  'then-current site prices (freeze, not true book-time). Keep '
  'site_price_for_night / site_stay_total_price backward-compatible with '
  'stored rules JSON (or migrate snapshots).';

COMMENT ON COLUMN public.bookings.pricing_rules_snapshot IS
  'Site pricing_rules object at create_booking (#143/#149). Paired with '
  'price_base_snapshot; must be a JSON object when set. Server-owned '
  '(not in authenticated SELECT grant). Pre-snapshot rows backfilled from '
  'then-current site.rules. Helper reinterpretation risk: prefer nightly '
  'price arrays only if helpers cannot stay backward-compatible.';

COMMENT ON FUNCTION public.create_booking(uuid, date, date, uuid, integer) IS
  'D5/A23/A25/#143: pending hold. Persists price_base_snapshot + '
  'pricing_rules_snapshot (create-time site inputs for occupancy). '
  'Out-of-range p_guests → DETAIL invalid_guests. Over capacity → DETAIL '
  'over_capacity, HINT = live max_guests. NULL p_guests skips capacity '
  '(MVP: same as search omit guests). Requires p_guests when pricing_rules '
  'have usable per-person. Pricing helpers must remain backward-compatible '
  'with stored pricing_rules_snapshot.';

COMMENT ON FUNCTION public.campground_occupancy_by_site(uuid, date, date) IS
  'E3 occupancy: per-site breakdown for half-open [p_from, p_to). '
  'capacity_site_nights = nights on/after (sites.created_at UTC date − 1), matching '
  'create_booking earliest check-in grace. Hard-deleted sites omitted (CASCADE). '
  'Confirmed revenue: fully-inside stays = total_price; edge stays attributed via '
  'booking price_base_snapshot + pricing_rules_snapshot (+ guest_count) when set, '
  'else current site base/rules (post-backfill fallback should be rare); scaled to '
  'total_price (lodging only; no taxes/fees yet). Pending = live holds. Requires '
  'can_manage_campground. Cap 366. Keep site_stay_total_price semantics '
  'backward-compatible with stored snapshots.';

COMMENT ON FUNCTION public.site_stay_total_price(numeric, jsonb, date, date, integer) IS
  'Sum of site_price_for_night over half-open [check_in, check_out). Optional '
  'p_guests for per-person. NULL when window invalid or longer than '
  'booking_max_nights() (anon DoS guard). #143: occupancy and create_booking '
  'snapshots reprice stored pricing_rules_snapshot through this helper — '
  'semantic changes must stay backward-compatible or migrate snapshots.';

COMMIT;
