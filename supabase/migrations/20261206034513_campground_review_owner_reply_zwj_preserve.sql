-- L2.5 (#118): strip only U+200B / U+2060 / U+FEFF from owner_reply; keep
-- U+200C (ZWNJ) and U+200D (ZWJ) for emoji sequences / some scripts.
-- Leave #103 open (JWT freeze / edited_at probes parked there).

BEGIN;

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
  -- Invisible only: ZWSP / word-joiner / BOM. Keep ZWNJ (U+200C) and ZWJ
  -- (U+200D) for emoji sequences and scripts that need them.
  v := regexp_replace(
    v,
    U&'[\200B\2060\FEFF]',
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
  'Normalize owner_reply: CRLF→LF, Unicode spaces→space, strip ZWSP/WJ/BOM '
  '(keep ZWNJ/ZWJ), trim; empty/NBSP/ZWSP-only → NULL. L2.5 (#118).';

COMMIT;
