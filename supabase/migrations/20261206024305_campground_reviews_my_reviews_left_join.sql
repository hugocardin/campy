-- #112 review: LEFT JOIN stay metadata so own reviews never vanish from edit
-- list when booking/site FKs are later relaxed. Date fallback stays reachable.

BEGIN;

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
  LEFT JOIN public.bookings AS b ON b.id = r.booking_id
  LEFT JOIN public.sites AS s ON s.id = b.site_id
  WHERE r.user_id = (SELECT auth.uid())
    AND p_campground_id IS NOT NULL
    AND r.campground_id = p_campground_id
  ORDER BY r.created_at DESC;
$$;

COMMENT ON FUNCTION public.my_campground_reviews(uuid) IS
  'Own reviews for a park (edit UI). SECURITY DEFINER so authenticated SELECT '
  'need not grant user_id / booking_id (#103/#112). LEFT JOIN stay site_name + '
  'check_in/check_out for edit-select labels (null stay → client date fallback). '
  'Requires non-null p_campground_id.';

COMMIT;
