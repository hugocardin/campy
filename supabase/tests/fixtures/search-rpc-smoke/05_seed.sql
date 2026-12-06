-- Minimal active park + site so plain list/near return > 0 under anon RLS.

INSERT INTO public.commission_types (id, name)
VALUES (1, 'percent'), (2, 'fixed')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.booking_statuses (id, name)
VALUES (1, 'pending'), (2, 'confirmed'), (3, 'cancelled'), (4, 'refunded')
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
