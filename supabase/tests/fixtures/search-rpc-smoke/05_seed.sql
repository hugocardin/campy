-- Ephemeral --local fixture seed only (not for shared / staging DBs).
-- Two active parks with different name/city/price so order asserts can fail
-- closed; one visible review on the park that sorts *last* by name so
-- sort_key=rating top differs from name ASC (#129 / #137 review).

INSERT INTO public.commission_types (id, name)
VALUES (1, 'percent'), (2, 'fixed')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.booking_statuses (id, name)
VALUES (1, 'pending'), (2, 'confirmed'), (3, 'cancelled'), (4, 'refunded')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_roles (id, code)
VALUES
  (1, 'user'),
  (2, 'owner'),
  (3, 'admin'),
  (4, 'platform_admin')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.site_types (code, label_en, label_fr, is_lodging, requires_max_rig, allows_driveway, guest_filterable)
VALUES
  ('TENT', 'Tent', 'Tente', false, false, true, true),
  ('RV', 'RV', 'VR', false, true, true, true),
  ('RV_AND_TENT', 'RV and Tent', 'VR et tente', false, true, true, true),
  ('LODGING', 'Lodging', 'Hébergement', true, false, false, true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.amenity_categories (id, code)
VALUES (1, 'utilities')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.amenities (code, category_id)
VALUES
  ('WATER', 1),
  ('SEWER', 1),
  ('DUMP_STATION', 1),
  ('WIFI', 1)
ON CONFLICT (code) DO NOTHING;

-- Park A (lexicographically after Alpha): Squamish / CAD 45 — holds the review.
INSERT INTO public.campgrounds (
  id, owner_id, name, city, province, country, location, active, currency, commission_type_id, commission_value
) VALUES (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  'Smoke Test Park',
  'Squamish',
  'BC',
  'CA',
  public.ST_SetSRID(public.ST_MakePoint(-123.12, 49.28), 4326)::public.geography,
  true,
  'CAD',
  1,
  0
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sites (
  id, campground_id, name, site_type_id, price_per_night_base, electricity_amps, max_guests, driveway_type, max_rig_length
)
SELECT
  '33333333-3333-4333-8333-333333333333',
  '11111111-1111-4111-8111-111111111111',
  'S-1',
  st.id,
  45,
  ARRAY[30]::smallint[],
  4,
  'BACK_IN',
  40
FROM public.site_types st
WHERE st.code = 'RV'
LIMIT 1
ON CONFLICT (id) DO NOTHING;

-- Park B (name/city before Smoke Test; higher price). Location near Squamish
-- so both parks fall inside the smoke near radius_m=200000 clamp.
INSERT INTO public.campgrounds (
  id, owner_id, name, city, province, country, location, active, currency, commission_type_id, commission_value
) VALUES (
  '44444444-4444-4444-8444-444444444444',
  '22222222-2222-4222-8222-222222222222',
  'Alpha Smoke Park',
  'Banff',
  'AB',
  'CA',
  public.ST_SetSRID(public.ST_MakePoint(-123.10, 49.30), 4326)::public.geography,
  true,
  'CAD',
  1,
  0
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sites (
  id, campground_id, name, site_type_id, price_per_night_base, electricity_amps, max_guests, driveway_type, max_rig_length
)
SELECT
  '55555555-5555-4555-8555-555555555555',
  '44444444-4444-4444-8444-444444444444',
  'A-1',
  st.id,
  90,
  ARRAY[30]::smallint[],
  4,
  'PULL_THROUGH',
  45
FROM public.site_types st
WHERE st.code = 'RV'
LIMIT 1
ON CONFLICT (id) DO NOTHING;

-- Guest + past confirmed booking on Park A (reviewed park).
INSERT INTO auth.users (id, email)
VALUES (
  '66666666-6666-4666-8666-666666666666',
  'smoke-guest@example.com'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, role_id, full_name, email)
VALUES (
  '66666666-6666-4666-8666-666666666666',
  1,
  'Smoke Guest',
  'smoke-guest@example.com'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.bookings (
  id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
) VALUES (
  '77777777-7777-4777-8777-777777777777',
  '66666666-6666-4666-8666-666666666666',
  '33333333-3333-4333-8333-333333333333',
  (CURRENT_DATE - 14),
  (CURRENT_DATE - 10),
  180.00,
  2,
  2
)
ON CONFLICT (id) DO NOTHING;

-- Bypass guest INSERT eligibility trigger (auth.uid / stay-ended checks) —
-- seed only. Transactional so a failed INSERT re-enables the trigger.
BEGIN;
ALTER TABLE public.campground_reviews DISABLE TRIGGER trg_campground_reviews_before_write;

INSERT INTO public.campground_reviews (
  id,
  campground_id,
  booking_id,
  user_id,
  rating,
  body,
  author_display_name,
  booking_confirmed,
  hidden_at
) VALUES (
  '88888888-8888-4888-8888-888888888888',
  '11111111-1111-4111-8111-111111111111',
  '77777777-7777-4777-8777-777777777777',
  '66666666-6666-4666-8666-666666666666',
  5,
  'Great stay for smoke rating path.',
  'Smoke',
  true,
  NULL
)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.campground_reviews ENABLE TRIGGER trg_campground_reviews_before_write;
COMMIT;
