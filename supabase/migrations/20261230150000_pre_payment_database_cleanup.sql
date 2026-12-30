-- Issue 250: pre-payment database cleanup.
-- Drop unused functions and the redundant bookings_site_idx, add the
-- foreign-key indexes that matter when sites or amenities are deleted,
-- add non-negative CHECKs, rewrite the commission_types SELECT policy so
-- current_user_role_code() runs once per statement, revoke authenticated
-- and leftover PUBLIC EXECUTE on 17 trigger functions, and enable RLS on
-- owners_stripe when that table exists.
--
-- Leave issues 250, 249, and 198 open. Apply after merge. Do not apply to
-- shared/live Supabase from this PR.

BEGIN;

-- Unused wrappers and the legacy timestamp helper. Drop by full signature.
-- Older matching-site overloads are already gone after later migrations;
-- DROP IF EXISTS keeps a leftover signature from surviving.
DROP FUNCTION IF EXISTS public.update_timestamp();

DROP FUNCTION IF EXISTS public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date, integer
);
DROP FUNCTION IF EXISTS public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[]
);
DROP FUNCTION IF EXISTS public.campground_has_matching_site(
  uuid, smallint[], text[], text, numeric, text, text[], numeric, date, date,
  integer, integer, smallint[], integer
);

DROP FUNCTION IF EXISTS public.is_valid_listing_postal(text, text);

-- bookings_dates_idx already leads with site_id.
DROP INDEX IF EXISTS public.bookings_site_idx;

CREATE INDEX IF NOT EXISTS campground_season_site_rates_site_id_idx
  ON public.campground_season_site_rates (site_id);

CREATE INDEX IF NOT EXISTS booking_site_moves_from_site_id_idx
  ON public.booking_site_moves (from_site_id);

CREATE INDEX IF NOT EXISTS booking_site_moves_to_site_id_idx
  ON public.booking_site_moves (to_site_id);

CREATE INDEX IF NOT EXISTS campground_amenities_amenity_id_idx
  ON public.campground_amenities (amenity_id);

CREATE INDEX IF NOT EXISTS site_amenities_amenity_id_idx
  ON public.site_amenities (amenity_id);

CREATE INDEX IF NOT EXISTS user_notification_preferences_event_key_idx
  ON public.user_notification_preferences (event_key);

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_total_price_nonneg
  CHECK (total_price >= 0);

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_commission_amount_nonneg
  CHECK (commission_amount IS NULL OR commission_amount >= 0);

ALTER TABLE public.sites
  ADD CONSTRAINT sites_price_per_night_base_nonneg
  CHECK (price_per_night_base >= 0);

DROP POLICY IF EXISTS "Owners, admins and platform_admin can read commission_types"
  ON public.commission_types;
CREATE POLICY "Owners, admins and platform_admin can read commission_types"
  ON public.commission_types
  FOR SELECT
  TO authenticated
  USING (
    (SELECT public.current_user_role_code()) = ANY (
      ARRAY['owner'::text, 'admin'::text, 'platform_admin'::text]
    )
  );

-- Trigger functions: Postgres checks EXECUTE when the trigger is created,
-- not when it fires. Keep service_role. Revoke leftover PUBLIC as well.
REVOKE EXECUTE ON FUNCTION public._campy_message_after_insert() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.audit_notification_event_type_change() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.bookings_refuse_same_day_turnover() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.bookings_seasonal_guard() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.campground_age_bands_enforce_coverage() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.campground_review_flags_before_insert() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.campground_season_site_rates_guard() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.campground_seasons_guard_booked_dates() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.campgrounds_normalize_listing_location() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.guard_notification_read_at() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_campground_currency_change() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_hookup_amenity_codes() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.protect_seeded_site_type_codes() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.restrict_campground_updates() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.site_types_enforce_sites_compatible() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.sites_enforce_type_attributes() FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION public.sites_lock_campground_for_currency() FROM PUBLIC, authenticated;

GRANT EXECUTE ON FUNCTION public._campy_message_after_insert() TO service_role;
GRANT EXECUTE ON FUNCTION public.audit_notification_event_type_change() TO service_role;
GRANT EXECUTE ON FUNCTION public.bookings_refuse_same_day_turnover() TO service_role;
GRANT EXECUTE ON FUNCTION public.bookings_seasonal_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.campground_age_bands_enforce_coverage() TO service_role;
GRANT EXECUTE ON FUNCTION public.campground_review_flags_before_insert() TO service_role;
GRANT EXECUTE ON FUNCTION public.campground_season_site_rates_guard() TO service_role;
GRANT EXECUTE ON FUNCTION public.campground_seasons_guard_booked_dates() TO service_role;
GRANT EXECUTE ON FUNCTION public.campgrounds_normalize_listing_location() TO service_role;
GRANT EXECUTE ON FUNCTION public.guard_notification_read_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.protect_campground_currency_change() TO service_role;
GRANT EXECUTE ON FUNCTION public.protect_hookup_amenity_codes() TO service_role;
GRANT EXECUTE ON FUNCTION public.protect_seeded_site_type_codes() TO service_role;
GRANT EXECUTE ON FUNCTION public.restrict_campground_updates() TO service_role;
GRANT EXECUTE ON FUNCTION public.site_types_enforce_sites_compatible() TO service_role;
GRANT EXECUTE ON FUNCTION public.sites_enforce_type_attributes() TO service_role;
GRANT EXECUTE ON FUNCTION public.sites_lock_campground_for_currency() TO service_role;

ALTER TABLE IF EXISTS public.owners_stripe ENABLE ROW LEVEL SECURITY;

-- Fail the apply if any overload of a dropped function is still present.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'update_timestamp',
        'campground_has_matching_site',
        'is_valid_listing_postal'
      )
  ) THEN
    RAISE EXCEPTION '#250: leftover overload of a dropped function';
  END IF;
END $$;

COMMIT;
