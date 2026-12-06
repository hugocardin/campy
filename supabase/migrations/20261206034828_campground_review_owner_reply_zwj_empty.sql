-- L2.5 (#118): ZWJ/ZWNJ-only owner_reply → NULL (visibility test), while
-- keeping ZWJ/ZWNJ in stored text when there is visible content.
-- Leave #103 open.

BEGIN;

CREATE OR REPLACE FUNCTION public._campy_normalize_owner_reply(p_reply text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v text := p_reply;
  v_visible text;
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
  -- Invisible only in stored text: ZWSP / word-joiner / BOM.
  -- Keep ZWNJ (U+200C) and ZWJ (U+200D) for emoji sequences / scripts.
  v := regexp_replace(
    v,
    U&'[\200B\2060\FEFF]',
    '',
    'g'
  );
  v := NULLIF(btrim(v, E' \n\t'), '');

  -- Visibility: ZWJ/ZWNJ alone must not create an invisible public reply.
  IF v IS NOT NULL THEN
    v_visible := regexp_replace(
      v,
      U&'[\200B-\200D\2060\FEFF[:space:]]',
      '',
      'g'
    );
    IF v_visible = '' THEN
      RETURN NULL;
    END IF;
  END IF;

  RETURN v;
END;
$$;

COMMENT ON FUNCTION public._campy_normalize_owner_reply(text) IS
  'Normalize owner_reply: CRLF→LF, Unicode spaces→space, strip ZWSP/WJ/BOM '
  '(keep ZWNJ/ZWJ in stored text); ZWJ/ZWNJ/space-only → NULL. L2.5 (#118).';

COMMIT;
