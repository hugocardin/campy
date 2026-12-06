-- L2.5 review round 2 (#118): relax owner_replied_by pair CHECK for ON DELETE
-- SET NULL; strip zero-width/BOM in reply normalize. Leave #103 open.

BEGIN;

-- ---------------------------------------------------------------------------
-- Pair CHECK: reply ↔ replied_at only (owner_replied_by nullable like hidden_by
-- when the profiles row is hard-deleted → ON DELETE SET NULL).
-- ---------------------------------------------------------------------------
ALTER TABLE public.campground_reviews
  DROP CONSTRAINT IF EXISTS campground_reviews_owner_reply_pair_chk;

ALTER TABLE public.campground_reviews
  ADD CONSTRAINT campground_reviews_owner_reply_pair_chk
  CHECK (
    (owner_reply IS NULL) = (owner_replied_at IS NULL)
  );

COMMENT ON CONSTRAINT campground_reviews_owner_reply_pair_chk
  ON public.campground_reviews IS
  'owner_reply and owner_replied_at null together. owner_replied_by may be NULL '
  'when profiles hard-delete SET NULL (same idea as hidden_by with hidden_at set).';

-- ---------------------------------------------------------------------------
-- Strip zero-width / BOM before emptiness / visibility check
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._campy_normalize_owner_reply(p_reply text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text := p_reply;
BEGIN
  IF v IS NULL THEN
    RETURN NULL;
  END IF;

  v := replace(v, E'\r\n', E'\n');
  v := replace(v, E'\r', E'\n');
  -- NBSP and other Zs / line separators → regular space (keep LF)
  v := regexp_replace(
    v,
    U&'[\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]',
    ' ',
    'g'
  );
  -- Zero-width / BOM (must strip before [^[:space:]] visibility check)
  v := regexp_replace(
    v,
    U&'[\200B-\200D\2060\FEFF]',
    '',
    'g'
  );
  v := NULLIF(btrim(v, E' \n\t'), '');

  IF v IS NOT NULL AND v !~ '[^[:space:]]' THEN
    RETURN NULL;
  END IF;

  RETURN v;
END;
$$;

COMMENT ON FUNCTION public._campy_normalize_owner_reply(text) IS
  'Normalize owner_reply: CRLF→LF, Unicode spaces→space, strip ZW/BOM, trim; '
  'empty/NBSP/ZW-only → NULL. Internal helper for L2.5 (#118).';

COMMIT;
