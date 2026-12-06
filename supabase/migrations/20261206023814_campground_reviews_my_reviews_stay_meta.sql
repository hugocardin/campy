-- #112: stay metadata on my_campground_reviews for edit-select labels.
-- site_name / check_in / check_out only — still no booking_id to the client.
-- DROP required: RETURNS TABLE shape change (CREATE OR REPLACE cannot alter it).

BEGIN;

DROP FUNCTION IF EXISTS public.my_campground_reviews(uuid);

CREATE OR REPLACE FUNCTION public.my_campground_reviews(p_campground_id uuid)
RETURNS TABLE (
  id uuid,
  campground_id uuid,
  rating smallint,
  body text,
  author_display_name text,
  created_at timestamptz,
  updated_at timestamptz,
  edited_at timestamptz,
  booking_confirmed boolean,
  hidden_at timestamptz,
  site_name text,
  check_in date,
  check_out date
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    r.id,
    r.campground_id,
    r.rating,
    r.body,
    r.author_display_name,
    r.created_at,
    r.updated_at,
    r.edited_at,
    r.booking_confirmed,
    r.hidden_at,
    s.name AS site_name,
    b.check_in,
    b.check_out
  FROM public.campground_reviews AS r
  INNER JOIN public.bookings AS b ON b.id = r.booking_id
  INNER JOIN public.sites AS s ON s.id = b.site_id
  WHERE r.user_id = (SELECT auth.uid())
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
  ORDER BY r.created_at DESC;
$$;

REVOKE ALL ON FUNCTION public.my_campground_reviews(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.my_campground_reviews(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.my_campground_reviews(uuid) TO authenticated;

COMMENT ON FUNCTION public.my_campground_reviews(uuid) IS
  'Own reviews for a park (edit UI). SECURITY DEFINER so authenticated SELECT '
  'need not grant user_id / booking_id (#103/#112). Includes stay site_name + '
  'check_in/check_out for edit-select labels. Requires non-null p_campground_id.';

COMMIT;
