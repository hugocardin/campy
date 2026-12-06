-- #119 review-fix (do not edit 20261206040854).
-- 1) Trusted-path BEFORE INSERT: force source=owner_hide_audit
--    (column DEFAULT 'report' is applied before BEFORE INSERT, so COALESCE
--    never saw NULL).
-- 2) Document: live backfill count for is_owner_flag AND source=report AND
--    status<>'open' was 0; open-only backfill in 40854 is intentional.

BEGIN;

CREATE OR REPLACE FUNCTION public.campground_review_flags_before_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_review public.campground_reviews%ROWTYPE;
  v_recent integer;
  v_trusted boolean := (
    nullif(current_setting('campy.review_moderate', true), '') = '1'
  );
BEGIN
  IF NOT public._campy_write_caller_allowed() THEN
    RAISE EXCEPTION 'campground_review_flags not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags require authenticated user'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public._campy_caller_is_live() THEN
    RAISE EXCEPTION 'campground_review_flags account deleted'
      USING ERRCODE = 'U0001';
  END IF;

  NEW.reporter_id := v_uid;
  NEW.created_at := now();
  IF NEW.status IS NULL OR NOT v_trusted THEN
    NEW.status := 'open';
  END IF;

  IF NEW.reason IS NOT NULL THEN
    NEW.reason := replace(NEW.reason, E'\r\n', E'\n');
    NEW.reason := replace(NEW.reason, E'\r', E'\n');
    NEW.reason := NULLIF(btrim(NEW.reason, E' \n\t'), '');
  END IF;

  IF NEW.reason IS NULL THEN
    RAISE EXCEPTION 'campground_review_flags reason required'
      USING ERRCODE = '23502';
  END IF;

  -- Trusted path: set_campground_review_hidden owner-hide audit (review may
  -- already be hidden). Skip guest not_flaggable / rate limit, but still
  -- require can_moderate (same hardening as reviews before_write GUC path).
  IF v_trusted THEN
    SELECT *
      INTO v_review
    FROM public.campground_reviews AS r
    WHERE r.id = NEW.review_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'campground_review_flags review not flaggable'
        USING ERRCODE = 'U0005',
              DETAIL = 'not_flaggable';
    END IF;

    IF NOT public.can_moderate_campground_reviews(v_review.campground_id) THEN
      RAISE EXCEPTION 'campground_review_flags permission denied'
        USING ERRCODE = '42501';
    END IF;

    -- Force audit source: DEFAULT 'report' is already applied before this
    -- trigger, so COALESCE(NEW.source, ...) never helps (#119 review).
    NEW.source := 'owner_hide_audit';

    NEW.is_owner_flag := COALESCE(
      NEW.is_owner_flag,
      public.is_campground_park_owner(v_review.campground_id)
    );
    RETURN NEW;
  END IF;

  -- Guest/owner report path: force source=report (ignore client).
  NEW.source := 'report';

  SELECT *
    INTO v_review
  FROM public.campground_reviews AS r
  WHERE r.id = NEW.review_id;

  -- Unified DETAIL so callers cannot distinguish missing vs hidden vs self.
  IF NOT FOUND
     OR v_review.user_id = v_uid
     OR v_review.hidden_at IS NOT NULL
     OR NOT v_review.booking_confirmed THEN
    RAISE EXCEPTION 'campground_review_flags review not flaggable'
      USING ERRCODE = 'U0005',
            DETAIL = 'not_flaggable';
  END IF;

  NEW.is_owner_flag := public.is_campground_park_owner(v_review.campground_id);

  PERFORM pg_advisory_xact_lock(
    hashtext('campy_review_flag:' || v_uid::text)
  );

  SELECT COUNT(*)::integer
    INTO v_recent
  FROM public.campground_review_flags AS f
  WHERE f.reporter_id = v_uid
    AND f.source = 'report'
    AND f.created_at > (now() - interval '1 hour');

  IF v_recent >= 10 THEN
    RAISE EXCEPTION 'campground_review_flags rate limited'
      USING ERRCODE = 'U0006',
            DETAIL = 'flag_rate_limited';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.campground_review_flags_before_insert() IS
  'Stamp reporter/source/is_owner_flag/open; require _campy_write_caller_allowed; '
  'unified not_flaggable; advisory-locked 10/hour rate on source=report. When '
  'campy.review_moderate=1 (owner-hide audit), skip guest gates but require '
  'can_moderate and FORCE source=owner_hide_audit (#103/#117/#119).';

COMMIT;
