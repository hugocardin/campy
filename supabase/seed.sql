-- Dev / local demo data only — do not apply as a schema migration.
--
-- Multi-country demo parks (#194 slice 2). Safe to re-run: inserts only when
-- the named park is missing. Does not change existing Canadian rows.
-- Keep at least one inactive park (Moraine Lake / SMOKE-Test).

INSERT INTO public.campgrounds (
  owner_id, name, description, address, city, province, country, currency,
  location, website, phone, active
)
SELECT
  c.owner_id,
  'Cougar Rock Campground',
  'Demo US campground near Mount Rainier for country UI checks.',
  'Longmire Road',
  'Ashford',
  'WA',
  'US',
  'USD',
  ST_SetSRID(ST_MakePoint(-121.786, 46.770), 4326)::geography,
  'https://www.nps.gov/mora/planyourvisit/cougar-rock-campground.htm',
  '+1 360-569-2211',
  true
FROM public.campgrounds AS c
WHERE c.name = 'Alice Lake Provincial Park'
  AND NOT EXISTS (
    SELECT 1 FROM public.campgrounds x WHERE x.name = 'Cougar Rock Campground'
  )
LIMIT 1;

INSERT INTO public.campgrounds (
  owner_id, name, description, address, city, province, country, currency,
  location, website, phone, active
)
SELECT
  c.owner_id,
  'Todos Santos Surf Camp',
  'Demo Mexico campground for country UI checks.',
  'Camino a la Poza',
  'Todos Santos',
  'BCS',
  'MX',
  'MXN',
  ST_SetSRID(ST_MakePoint(-110.223, 23.447), 4326)::geography,
  'https://example.com/todos-santos-surf-camp',
  '+52 612-555-0140',
  true
FROM public.campgrounds AS c
WHERE c.name = 'Alice Lake Provincial Park'
  AND NOT EXISTS (
    SELECT 1 FROM public.campgrounds x WHERE x.name = 'Todos Santos Surf Camp'
  )
LIMIT 1;

INSERT INTO public.sites (
  campground_id, name, site_type_id, price_per_night_base, max_guests
)
SELECT c.id, v.site, st.id, v.price, 6
FROM public.campgrounds AS c
JOIN public.site_types AS st ON st.code = 'TENT'
JOIN (
  VALUES
    ('Cougar Rock Campground', 'CR-1', 42.00),
    ('Todos Santos Surf Camp', 'TS-1', 850.00)
) AS v(park, site, price) ON c.name = v.park
WHERE NOT EXISTS (
  SELECT 1 FROM public.sites s
  WHERE s.campground_id = c.id AND s.name = v.site
);

--
-- Prerequisites (not seeded here):
--   * Amenity codes WATER / SEWER (from
--     20261115191024_search_campgrounds_hookup_filters)
--   * DUMP_STATION amenity + sites.driveway_type
--     (20261116022329_dump_driveway_rig_search + RPC follow-ups)
--   * sites.electricity_amps (20261116014604 + harden + 20261128184001 merge)
--     Allowed: 15 (15/20A tier), 30, 50
--     AL-12 uses {30,50} on purpose so local/demo can show a multi-outlet site
--   * ELECTRICITY amenity retired (amps column only)
--   * The named campgrounds and sites below (Campy demo catalog). On a fresh
--     `supabase db reset` with no park/site seed, this INSERT matches nothing.
--
-- After parks/sites exist, run this (or paste into SQL Editor) so hookup /
-- dump / driveway / rig filters are exercisable locally.

UPDATE public.sites AS s
SET electricity_amps = v.amps,
    updated_at = now()
FROM (
  VALUES
    -- 15/20A + 50A pedestal
    ('Alice Lake Provincial Park', 'AL-1', ARRAY[15, 50]::smallint[]),
    -- 30A + 50A pedestal (demo multi-outlet; not part of the 15/20 merge itself)
    ('Alice Lake Provincial Park', 'AL-12', ARRAY[30, 50]::smallint[]),
    -- 50A-only pedestal
    ('Green Point Campground – Pacific Rim', 'GP-21', ARRAY[50]::smallint[])
) AS v(park, site, amps)
JOIN public.campgrounds AS c ON c.name = v.park
WHERE s.campground_id = c.id
  AND s.name = v.site;

UPDATE public.sites AS s
SET driveway_type = v.driveway,
    updated_at = now()
FROM (
  VALUES
    ('Alice Lake Provincial Park', 'AL-1', 'PULL_THROUGH'),
    ('Alice Lake Provincial Park', 'AL-12', 'BACK_IN'),
    ('Green Point Campground – Pacific Rim', 'GP-21', 'PULL_THROUGH'),
    ('Emerald Lake Campground', 'E-2', 'PULL_THROUGH'),
    ('Gold Creek Campground – Golden Ears', 'A3', 'BACK_IN')
) AS v(park, site, driveway)
JOIN public.campgrounds AS c ON c.name = v.park
WHERE s.campground_id = c.id
  AND s.name = v.site;

INSERT INTO public.site_amenities (site_id, amenity_id)
SELECT s.id, a.id
FROM public.sites AS s
JOIN public.campgrounds AS c ON c.id = s.campground_id
JOIN public.amenities AS a ON a.code IN ('WATER', 'SEWER')
WHERE (c.name, s.name, a.code) IN (
  ('Alice Lake Provincial Park', 'AL-1', 'WATER'),
  ('Alice Lake Provincial Park', 'AL-1', 'SEWER'),
  ('Green Point Campground – Pacific Rim', 'GP-21', 'WATER'),
  ('Emerald Lake Campground', 'E-2', 'WATER'),
  ('Gold Creek Campground – Golden Ears', 'A2', 'SEWER')
)
ON CONFLICT (site_id, amenity_id) DO NOTHING;

INSERT INTO public.campground_amenities (campground_id, amenity_id)
SELECT c.id, a.id
FROM public.campgrounds AS c
CROSS JOIN public.amenities AS a
WHERE a.code = 'DUMP_STATION'
  AND c.name IN (
    'Alice Lake Provincial Park',
    'Green Point Campground – Pacific Rim'
  )
ON CONFLICT (campground_id, amenity_id) DO NOTHING;

-- Guest amenity filter demo (§24): park-level links (AND match).
INSERT INTO public.campground_amenities (campground_id, amenity_id)
SELECT c.id, a.id
FROM public.campgrounds AS c
CROSS JOIN public.amenities AS a
WHERE (c.name, a.code) IN (
  ('Alice Lake Provincial Park', 'WIFI'),
  ('Alice Lake Provincial Park', 'PET FRIENDLY'),
  ('Alice Lake Provincial Park', 'FIRE PIT'),
  ('Emerald Lake Campground', 'WIFI'),
  ('Emerald Lake Campground', 'FIRE PIT'),
  ('Green Point Campground – Pacific Rim', 'PET FRIENDLY'),
  ('Green Point Campground – Pacific Rim', 'FIRE PIT'),
  ('Gold Creek Campground – Golden Ears', 'WIFI'),
  ('Gold Creek Campground – Golden Ears', 'SOCCER')
)
ON CONFLICT (campground_id, amenity_id) DO NOTHING;

-- A25 guest capacity demo (sites.max_guests; default 6 from migration).
UPDATE public.sites AS s
SET max_guests = v.max_guests,
    updated_at = now()
FROM (
  VALUES
    ('Alice Lake Provincial Park', 'AL-1', 6),
    ('Alice Lake Provincial Park', 'AL-12', 6),
    ('Emerald Lake Campground', 'E-2', 4),
    ('Emerald Lake Campground', 'Lac3', 8),
    ('Gold Creek Campground – Golden Ears', 'A1', 6),
    ('Gold Creek Campground – Golden Ears', 'A2', 2),
    ('Gold Creek Campground – Golden Ears', 'A3', 4),
    ('Green Point Campground – Pacific Rim', 'GP-21', 6),
    ('Green Point Campground – Pacific Rim', 'GP-8', 5),
    ('Moraine Lake Rockpile Campground', 'B1', 4),
    ('SMOKE-Test Campground', 'SMOKE-S1', 6)
) AS v(park, site, max_guests)
JOIN public.campgrounds AS c ON c.name = v.park
WHERE s.campground_id = c.id
  AND s.name = v.site;

-- Demo pet fees (#165). Alice Lake: $5 per pet per night, sites cap 2 pets.
-- Green Point: $10 per pet per stay; GP-8 disallows pets. Other parks keep
-- the default fee of 0 and NULL max_pets. Do not touch inactive parks.
UPDATE public.campgrounds
SET pet_fee_amount = 5.00,
    pet_fee_mode = 'per_night',
    updated_at = now()
WHERE name = 'Alice Lake Provincial Park'
  AND active;

UPDATE public.campgrounds
SET pet_fee_amount = 10.00,
    pet_fee_mode = 'per_stay',
    updated_at = now()
WHERE name = 'Green Point Campground – Pacific Rim'
  AND active;

UPDATE public.sites AS s
SET max_pets = v.max_pets,
    updated_at = now()
FROM (
  VALUES
    ('Alice Lake Provincial Park', 'AL-1', 2::smallint),
    ('Alice Lake Provincial Park', 'AL-12', 2::smallint),
    ('Green Point Campground – Pacific Rim', 'GP-21', 1::smallint),
    ('Green Point Campground – Pacific Rim', 'GP-8', 0::smallint)
) AS v(park, site, max_pets)
JOIN public.campgrounds AS c ON c.name = v.park
WHERE s.campground_id = c.id
  AND s.name = v.site
  AND c.active;

-- Demo child age bands on one active park (#162). Other parks keep no bands
-- (legacy: every guest prices and counts as an adult). Do not touch inactive parks.
INSERT INTO public.campground_age_bands (
  campground_id, code, age_range, nightly_amount,
  counts_toward_capacity, counts_toward_included, sort_order
)
SELECT c.id, v.code, int4range(v.age_min, v.age_max, '[)'), v.nightly_amount,
       v.counts_toward_capacity, v.counts_toward_included, v.sort_order
FROM public.campgrounds AS c
CROSS JOIN (
  VALUES
    ('infant', 0, 6, 0.00, false, false, 1::smallint),
    ('child', 6, 16, 8.00, true, true, 2::smallint)
) AS v(code, age_min, age_max, nightly_amount, counts_toward_capacity, counts_toward_included, sort_order)
WHERE c.name = 'Alice Lake Provincial Park'
  AND c.active
ON CONFLICT (campground_id, code) DO UPDATE
SET age_range = EXCLUDED.age_range,
    nightly_amount = EXCLUDED.nightly_amount,
    counts_toward_capacity = EXCLUDED.counts_toward_capacity,
    counts_toward_included = EXCLUDED.counts_toward_included,
    sort_order = EXCLUDED.sort_order;

-- Demo ratings for search cards. Ratings are public.campground_reviews
-- aggregates (hidden_at IS NULL AND booking_confirmed), not a campground column.
-- Leave Green Point unrated. Do not touch inactive parks.
-- Requires the demo guest user@user.com and a confirmed stay that has ended.
-- Review insert checks auth.uid(), so this block sets the guest JWT claim for
-- the transaction. Idempotent on the fixed booking / review ids.
DO $$
DECLARE
  v_guest uuid;
  v_confirmed integer;
BEGIN
  SELECT id INTO v_guest FROM auth.users WHERE email = 'user@user.com';
  IF v_guest IS NULL THEN
    RAISE NOTICE 'demo ratings skipped: user@user.com is missing';
    RETURN;
  END IF;

  v_confirmed := public._campy_booking_status_id('confirmed');

  INSERT INTO public.bookings (
    id, user_id, site_id, check_in, check_out, total_price, status_id,
    confirmation_email_sent_at, guest_count
  )
  SELECT v.booking_id, v_guest, s.id, v.check_in, v.check_out, v.total_price,
         v_confirmed, now(), 2
  FROM (
    VALUES
      ('a1000000-0000-4000-8000-000000000001'::uuid, 'Alice Lake Provincial Park', 'AL-1', DATE '2026-11-10', DATE '2026-11-12', 56.00),
      ('a1000000-0000-4000-8000-000000000002'::uuid, 'Emerald Lake Campground', 'E-2', DATE '2026-11-10', DATE '2026-11-12', 30.00),
      ('a1000000-0000-4000-8000-000000000003'::uuid, 'Gold Creek Campground – Golden Ears', 'A1', DATE '2026-11-10', DATE '2026-11-12', 124.00)
  ) AS v(booking_id, park, site, check_in, check_out, total_price)
  JOIN public.campgrounds AS c ON c.name = v.park
  JOIN public.sites AS s ON s.campground_id = c.id AND s.name = v.site
  WHERE c.active
  ON CONFLICT (id) DO NOTHING;

  PERFORM set_config('request.jwt.claim.sub', v_guest::text, true);
  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_guest::text, 'role', 'authenticated')::text,
    true
  );

  INSERT INTO public.campground_reviews (id, booking_id, rating, body)
  SELECT v.review_id, v.booking_id, v.rating, v.body
  FROM (
    VALUES
      ('b1000000-0000-4000-8000-000000000001'::uuid, 'a1000000-0000-4000-8000-000000000001'::uuid, 5::smallint, 'Quiet lakeside sites and an easy loop.'),
      ('b1000000-0000-4000-8000-000000000002'::uuid, 'a1000000-0000-4000-8000-000000000002'::uuid, 4::smallint, 'Good base for the lake, a little busy at dusk.'),
      ('b1000000-0000-4000-8000-000000000003'::uuid, 'a1000000-0000-4000-8000-000000000003'::uuid, 5::smallint, 'Spacious site and a short walk to the river.')
  ) AS v(review_id, booking_id, rating, body)
  WHERE EXISTS (SELECT 1 FROM public.bookings b WHERE b.id = v.booking_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.campground_reviews r
      WHERE r.id = v.review_id OR r.booking_id = v.booking_id
    );
END $$;
