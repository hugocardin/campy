-- Issue 233: cancel a confirmed booking before check-in (guest or park ops).
-- Leave the issue open. Apply this file only after merge.
-- Do not apply to shared/live Supabase from this PR.

BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_cancellations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL UNIQUE REFERENCES public.bookings (id) ON DELETE CASCADE,
  campground_id uuid NOT NULL REFERENCES public.campgrounds (id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT booking_cancellations_actor_role_chk CHECK (
    actor_role IN ('guest', 'owner', 'admin', 'platform_admin')
  ),
  CONSTRAINT booking_cancellations_reason_len CHECK (
    reason IS NULL OR char_length(reason) <= 500
  ),
  CONSTRAINT booking_cancellations_park_reason_chk CHECK (
    actor_role = 'guest'
    OR (
      reason IS NOT NULL
      AND char_length(btrim(reason)) BETWEEN 1 AND 500
    )
  ),
  CONSTRAINT booking_cancellations_guest_reason_chk CHECK (
    actor_role <> 'guest' OR reason IS NULL
  )
);

COMMENT ON TABLE public.booking_cancellations IS
  'Append-only cancel audit for confirmed bookings (#233). '
  'Written only by cancel_my_confirmed_booking / park_cancel_confirmed_booking. '
  'Guest cancel stores actor_role guest and a null reason. Park cancel requires a reason. '
  'actor_id RESTRICT matches bookings.user_id: accounts are anonymized, not hard-deleted.';

COMMENT ON COLUMN public.booking_cancellations.actor_role IS
  'guest | owner | admin | platform_admin at cancel time (#233).';

COMMENT ON COLUMN public.booking_cancellations.reason IS
  'Required park-side reason shown to the guest. Null when the guest cancelled.';

CREATE INDEX IF NOT EXISTS booking_cancellations_campground_created_idx
  ON public.booking_cancellations (campground_id, created_at DESC, id DESC);

ALTER TABLE public.booking_cancellations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS booking_cancellations_select_guest
  ON public.booking_cancellations;
CREATE POLICY booking_cancellations_select_guest
  ON public.booking_cancellations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.bookings AS b
      WHERE b.id = booking_id
        AND b.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS booking_cancellations_select_park_ops
  ON public.booking_cancellations;
CREATE POLICY booking_cancellations_select_park_ops
  ON public.booking_cancellations
  FOR SELECT TO authenticated
  USING ((SELECT public.can_manage_campground(campground_id)));

REVOKE ALL ON TABLE public.booking_cancellations FROM PUBLIC;
REVOKE ALL ON TABLE public.booking_cancellations FROM anon;
REVOKE ALL ON TABLE public.booking_cancellations FROM authenticated;
GRANT SELECT (
  id,
  booking_id,
  campground_id,
  actor_role,
  reason,
  created_at
) ON TABLE public.booking_cancellations TO authenticated;
GRANT ALL ON TABLE public.booking_cancellations TO service_role;

CREATE OR REPLACE FUNCTION public._campy_confirmed_booking_cancellable(
  p_booking public.bookings
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
  v_tz text;
  v_today date;
  v_campground_id uuid;
BEGIN
  SELECT bs.name INTO v_status
  FROM public.booking_statuses AS bs
  WHERE bs.id = p_booking.status_id;

  IF v_status IS DISTINCT FROM 'confirmed' THEN
    RETURN 'not_cancellable';
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = p_booking.site_id;

  SELECT c.timezone INTO v_tz
  FROM public.campgrounds AS c
  WHERE c.id = v_campground_id;

  v_today := (timezone(coalesce(v_tz, 'America/Toronto'), clock_timestamp()))::date;
  IF p_booking.check_in < v_today THEN
    RETURN 'check_in_passed';
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public._campy_confirmed_booking_cancellable(public.bookings) IS
  'NULL when a confirmed booking can still be cancelled (#233): status confirmed '
  'and check-in date has not passed in the park timezone. Check-in today is allowed.';

REVOKE ALL ON FUNCTION public._campy_confirmed_booking_cancellable(public.bookings)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public._campy_confirmed_booking_cancellable(public.bookings)
  FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public._campy_confirmed_booking_cancellable(public.bookings)
  TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_my_confirmed_booking(p_booking_id uuid)
RETURNS TABLE (
  booking_id uuid,
  status_name text,
  actor_role text,
  reason text,
  cancelled_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_booking public.bookings%ROWTYPE;
  v_site_id uuid;
  v_user_id uuid;
  v_campground_id uuid;
  v_block text;
  v_cancelled integer;
  v_created_at timestamptz;
BEGIN
  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL THEN
    RAISE EXCEPTION 'auth required'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'booking id required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  -- Read site_id before locking, then lock the site before the booking row.
  -- move_booking_site locks the site first; the opposite order can deadlock.
  SELECT b.site_id, b.user_id
    INTO v_site_id, v_user_id
  FROM public.bookings AS b
  WHERE b.id = p_booking_id;

  IF v_site_id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'not your booking'
      USING ERRCODE = '42501';
  END IF;

  PERFORM public._campy_lock_site_availability(v_site_id);

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_booking.site_id IS DISTINCT FROM v_site_id THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;

  IF v_booking.user_id IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'not your booking'
      USING ERRCODE = '42501';
  END IF;

  v_block := public._campy_confirmed_booking_cancellable(v_booking);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'booking cannot be cancelled'
      USING ERRCODE = '22023',
            DETAIL = v_block;
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_campground_id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  v_cancelled := public._campy_booking_status_id('cancelled');
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.id = v_booking.id;

  INSERT INTO public.booking_cancellations (
    booking_id,
    campground_id,
    actor_id,
    actor_role,
    reason
  ) VALUES (
    v_booking.id,
    v_campground_id,
    v_jwt,
    'guest',
    NULL
  )
  RETURNING created_at INTO v_created_at;

  RETURN QUERY
  SELECT v_booking.id, 'cancelled'::text, 'guest'::text, NULL::text, v_created_at;
END;
$$;

COMMENT ON FUNCTION public.cancel_my_confirmed_booking(uuid) IS
  'Guest cancels their own upcoming confirmed booking (#233). No reason. '
  'Sets status cancelled so the dates free up and writes a booking_cancellations audit row.';

REVOKE ALL ON FUNCTION public.cancel_my_confirmed_booking(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_my_confirmed_booking(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.cancel_my_confirmed_booking(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.park_cancel_confirmed_booking(
  p_booking_id uuid,
  p_reason text
)
RETURNS TABLE (
  booking_id uuid,
  status_name text,
  actor_role text,
  reason text,
  cancelled_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_jwt uuid;
  v_booking public.bookings%ROWTYPE;
  v_site_id uuid;
  v_campground_id uuid;
  v_block text;
  v_cancelled integer;
  v_reason text;
  v_role text;
  v_created_at timestamptz;
BEGIN
  v_jwt := (SELECT auth.uid());
  IF v_jwt IS NULL THEN
    RAISE EXCEPTION 'auth required'
      USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'booking id required'
      USING ERRCODE = '22023',
            DETAIL = 'invalid_args';
  END IF;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'reason required'
      USING ERRCODE = '22023',
            DETAIL = 'reason_required';
  END IF;
  IF char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'reason too long'
      USING ERRCODE = '22023',
            DETAIL = 'reason_too_long';
  END IF;

  -- Same lock order as move_booking_site: site availability, then booking row.
  SELECT b.site_id INTO v_site_id
  FROM public.bookings AS b
  WHERE b.id = p_booking_id;

  IF v_site_id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_site_id;

  IF v_campground_id IS NULL
     OR NOT public.can_manage_campground(v_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  IF public.is_platform_admin() THEN
    v_role := 'platform_admin';
  ELSIF public.is_support_admin() THEN
    v_role := 'admin';
  ELSE
    v_role := 'owner';
  END IF;

  PERFORM public._campy_lock_site_availability(v_site_id);

  SELECT b.* INTO v_booking
  FROM public.bookings AS b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF v_booking.id IS NULL THEN
    RAISE EXCEPTION 'booking not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_booking.site_id IS DISTINCT FROM v_site_id THEN
    RAISE EXCEPTION 'booking site changed'
      USING ERRCODE = '40001',
            DETAIL = 'site_changed';
  END IF;

  SELECT s.campground_id INTO v_campground_id
  FROM public.sites AS s
  WHERE s.id = v_booking.site_id;

  IF v_campground_id IS NULL
     OR NOT public.can_manage_campground(v_campground_id) THEN
    RAISE EXCEPTION 'park_ops required'
      USING ERRCODE = '42501';
  END IF;

  v_block := public._campy_confirmed_booking_cancellable(v_booking);
  IF v_block IS NOT NULL THEN
    RAISE EXCEPTION 'booking cannot be cancelled'
      USING ERRCODE = '22023',
            DETAIL = v_block;
  END IF;

  v_cancelled := public._campy_booking_status_id('cancelled');
  UPDATE public.bookings AS b
  SET
    status_id = v_cancelled,
    hold_expires_at = NULL,
    updated_at = clock_timestamp()
  WHERE b.id = v_booking.id;

  INSERT INTO public.booking_cancellations (
    booking_id,
    campground_id,
    actor_id,
    actor_role,
    reason
  ) VALUES (
    v_booking.id,
    v_campground_id,
    v_jwt,
    v_role,
    v_reason
  )
  RETURNING created_at INTO v_created_at;

  RETURN QUERY
  SELECT v_booking.id, 'cancelled'::text, v_role, v_reason, v_created_at;
END;
$$;

COMMENT ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) IS
  'Park owner, support admin, or platform admin cancels an upcoming confirmed '
  'booking for a campground they manage (#233). Reason is required. Guests cannot call this.';

REVOKE ALL ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.park_cancel_confirmed_booking(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.park_cancel_confirmed_booking(uuid, text)
  TO authenticated;

COMMIT;
