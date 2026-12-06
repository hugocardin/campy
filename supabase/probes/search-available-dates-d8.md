# Probe: search by available dates (D8)

Migrations (applied live; in-repo files match stamps):

- `20261201194342_search_available_dates_d8.sql` — optional `check_in`/`check_out` on guest search RPCs
- `20261201195534_search_available_dates_d8_review.sql` — INVOKER matching + `booking_max_nights()`; min_stay + past-date normalize
- `20261201200409_search_available_dates_d8_private_stay.sql` — first move to `private` + literal status ids
- `20261201201102_search_available_dates_d8_search_private.sql` — `search_private.site_stay_is_free`; restore `private` lockdown; status-id guard
- `20261206204120_revoke_service_role_search_execute.sql` — drop dangling `service_role` EXECUTE on `site_stay_is_free` + `search_campgrounds*` (#129)

## 0. Signatures / grants

```sql
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE (n.nspname = 'public' AND p.proname IN (
    'search_campgrounds',
    'search_campgrounds_near',
    'campground_matching_site_min_price',
    'normalize_campground_site_filter_params'
  ))
   OR (n.nspname = 'search_private' AND p.proname = 'site_stay_is_free')
ORDER BY n.nspname, 1, 2;
-- search_* end with check_in date, check_out date
-- matching ends with p_check_in date, p_check_out date
-- search_private.site_stay_is_free(uuid, date, date)

SELECT
  has_function_privilege(
    'anon',
    'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer)',
    'execute'
  ) AS anon_search, -- true
  has_schema_privilege('anon', 'private', 'USAGE') AS anon_private_usage, -- false
  has_schema_privilege('anon', 'search_private', 'USAGE') AS anon_search_private_usage, -- true
  has_function_privilege(
    'anon',
    'search_private.site_stay_is_free(uuid,date,date)',
    'execute'
  ) AS anon_search_stay, -- true (not PostgREST-exposed)
  has_function_privilege(
    'service_role',
    'search_private.site_stay_is_free(uuid,date,date)',
    'execute'
  ) AS service_search_stay, -- false (#129: guest-only; no search_private USAGE)
  has_function_privilege(
    'service_role',
    'public.search_campgrounds(text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer)',
    'execute'
  ) AS service_search, -- false (#129)
  has_function_privilege(
    'service_role',
    'public.search_campgrounds_near(double precision,double precision,double precision,text,text[],smallint[],boolean,boolean,boolean,text,numeric,text,text[],numeric,text[],text,text,integer,date,date,integer)',
    'execute'
  ) AS service_search_near, -- false (#129)
  has_schema_privilege('service_role', 'search_private', 'USAGE')
    AS service_search_private_usage, -- false
  -- Only this search_private function should be executable by anon:
  (SELECT count(*) FROM pg_proc p
   JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('private', 'search_private')
     AND has_function_privilege('anon', p.oid, 'execute')) AS anon_internal_exec_count, -- 1
  public._campy_booking_status_id('pending') AS pending_id, -- 1
  public._campy_booking_status_id('confirmed') AS confirmed_id, -- 2
  to_regprocedure('public.site_stay_is_free(uuid,date,date)') IS NULL
    AS public_helper_gone, -- true
  to_regprocedure('private.site_stay_is_free(uuid,date,date)') IS NULL
    AS private_helper_gone, -- true
  has_function_privilege(
    'anon',
    'public.site_dates_blocked(uuid,date,date)',
    'execute'
  ) AS anon_blocked_helper; -- false (unchanged)

SELECT prosecdef
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'campground_matching_site_min_price';
-- false (INVOKER)

SELECT prosecdef
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'search_private' AND p.proname = 'site_stay_is_free';
-- true (DEFINER)
```

## 1. Normalize (past / 90-night / min_stay cut-offs)

```sql
-- No dates → no restriction
SELECT check_in_norm, check_out_norm, has_site_filters
FROM public.normalize_campground_site_filter_params(
  NULL, false, false, NULL, NULL, NULL, NULL, NULL, NULL, NULL
);
-- null, null, false (unless other filters)

-- Valid half-open pair
SELECT check_in_norm, check_out_norm, has_site_filters
FROM public.normalize_campground_site_filter_params(
  NULL, false, false, NULL, NULL, NULL, NULL, NULL,
  DATE '2099-07-01', DATE '2099-07-04'
);
-- 2099-07-01, 2099-07-04, true

-- Partial → fail closed sentinel
SELECT check_in_norm, check_out_norm, has_site_filters
FROM public.normalize_campground_site_filter_params(
  NULL, false, false, NULL, NULL, NULL, NULL, NULL,
  DATE '2099-07-01', NULL
);
-- 2000-01-01, 2000-01-01, true → search yields 0 rows

-- Past check-in (before UTC today − 1) → sentinel
SELECT check_in_norm, check_out_norm
FROM public.normalize_campground_site_filter_params(
  NULL, false, false, NULL, NULL, NULL, NULL, NULL,
  (CURRENT_DATE - 3), (CURRENT_DATE - 1)
);
-- 2000-01-01, 2000-01-01

-- Exactly booking_max_nights() → kept
SELECT check_in_norm, check_out_norm,
       (check_out_norm - check_in_norm) AS nights
FROM public.normalize_campground_site_filter_params(
  NULL, false, false, NULL, NULL, NULL, NULL, NULL,
  DATE '2099-01-01', DATE '2099-04-01'
);
-- 2099-01-01, 2099-04-01, 90

-- 91 nights → sentinel
SELECT check_in_norm, check_out_norm
FROM public.normalize_campground_site_filter_params(
  NULL, false, false, NULL, NULL, NULL, NULL, NULL,
  DATE '2099-01-01', DATE '2099-04-02'
);
-- 2000-01-01, 2000-01-01
```

`min_stay_nights` is enforced in `campground_matching_site_min_price` (not normalize): stay nights must be `>= GREATEST(coalesce(min_stay_nights, 1), 1)`.

## 2. Availability filter (bookings + blocks)

```sql
BEGIN;

DO $probe$
DECLARE
  v_site uuid;
  v_cg uuid;
  v_user uuid;
  v_pending int;
  v_before int;
  v_after int;
BEGIN
  SELECT s.id, s.campground_id INTO v_site, v_cg
  FROM public.sites AS s
  JOIN public.campgrounds AS c ON c.id = s.campground_id
  WHERE c.active
  LIMIT 1;
  SELECT p.id INTO v_user FROM public.profiles AS p WHERE p.deleted_at IS NULL LIMIT 1;
  v_pending := public._campy_booking_status_id('pending');
  IF v_site IS NULL OR v_user IS NULL OR v_pending IS NULL THEN
    RAISE EXCEPTION 'probe needs active site + live profile + pending status';
  END IF;

  SELECT count(*)::int INTO v_before
  FROM public.search_campgrounds(
    check_in := DATE '2099-09-10',
    check_out := DATE '2099-09-12'
  )
  WHERE id = v_cg;

  INSERT INTO public.bookings (
    user_id, site_id, check_in, check_out, total_price, status_id
  ) VALUES (
    v_user, v_site, DATE '2099-09-10', DATE '2099-09-12', 1, v_pending
  );

  -- If this was the only free site at the park for those nights, park drops out.
  SELECT count(*)::int INTO v_after
  FROM public.search_campgrounds(
    check_in := DATE '2099-09-10',
    check_out := DATE '2099-09-12'
  )
  WHERE id = v_cg;

  IF v_before > 0 AND v_after > v_before THEN
    RAISE EXCEPTION 'availability filter widened unexpectedly';
  END IF;

  RAISE NOTICE 'D8 probe park % before=% before booking after=%', v_cg, v_before, v_after;
END;
$probe$;

ROLLBACK;
```

## 3. App URL

Guest search keeps dates with other filters:

- `?checkIn=YYYY-MM-DD&lastNight=YYYY-MM-DD` (inclusive last night)
- RPC receives half-open `check_in` / `check_out = lastNight + 1 day`
- Omit both → same results as today (no availability restriction)
- Server passes `earliestCheckInUtc` into list controls (SSR/hydration)
- Guest count still out of scope

## 4. Follow-ups (not D8)

- Guest count / occupancy capacity
- Effective `pricing_rules` nightly price for dated search (#40 parked)
- D9 Resend account / Edge secrets
