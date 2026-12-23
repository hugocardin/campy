-- Issue 163 slice 1: gallery URL validation, append cap, orphan-sweep exclusion.
-- Run only against a disposable local DB after applying
-- 20261223011500_campground_gallery_slice1.sql. Do not run on the shared project.
--
-- Uses a transaction and rolls back. Requires existing campgrounds / profiles /
-- user_roles (demo catalog is enough). Trusted writer = table owner / SQL editor.

BEGIN;

DO $$
DECLARE
  v_id uuid;
  v_other uuid;
  v_photos text[];
  v_url text;
  v_bad text;
  v_cover text;
  v_i integer;
  v_found boolean;
  v_project text := 'https://exampleproj.supabase.co';
BEGIN
  SELECT c.id INTO v_id
  FROM public.campgrounds AS c
  ORDER BY c.name
  LIMIT 1;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'campground_gallery.sql needs at least one campground row';
  END IF;

  SELECT c.id INTO v_other
  FROM public.campgrounds AS c
  WHERE c.id <> v_id
  ORDER BY c.name
  LIMIT 1;

  -- Trusted writer can seed a valid gallery URL (orphan exclusion setup).
  v_url := v_project || '/storage/v1/object/public/park-media/'
    || v_id::text || '/gallery/gallery-keep.jpg';
  v_cover := v_project || '/storage/v1/object/public/park-media/'
    || v_id::text || '/cover/cover-keep.jpg';

  UPDATE public.campgrounds
  SET photos = ARRAY[v_url],
      cover_photo = coalesce(cover_photo, v_cover)
  WHERE id = v_id;

  -- Orphan helper must treat the gallery URL as referenced.
  SELECT EXISTS (
    SELECT 1
    FROM private.park_media_referenced_url_paths(v_project) AS r
    WHERE r.url = v_url
      AND r.path = v_id::text || '/gallery/gallery-keep.jpg'
  ) INTO v_found;

  IF NOT v_found THEN
    RAISE EXCEPTION 'orphan sweep helper omitted campgrounds.photos URL %', v_url;
  END IF;

  -- Cap: fill to 12 then the 13th append must raise the cap marker.
  v_photos := ARRAY[]::text[];
  FOR v_i IN 1..12 LOOP
    v_photos := v_photos || ARRAY[
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/gallery/cap-' || v_i::text || '.jpg'
    ];
  END LOOP;

  UPDATE public.campgrounds SET photos = v_photos WHERE id = v_id;

  BEGIN
    PERFORM public.append_campground_photo(
      v_id,
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/gallery/cap-13.jpg'
    );
    RAISE EXCEPTION 'append_campground_photo should reject the 13th photo';
  EXCEPTION
    WHEN SQLSTATE 'P0001' THEN
      IF SQLERRM NOT LIKE '%park_media_campground_photos_at_cap%' THEN
        RAISE;
      END IF;
  END;

  -- Direct UPDATE past the cap must fail the CHECK.
  BEGIN
    UPDATE public.campgrounds
    SET photos = v_photos || ARRAY[
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/gallery/cap-13.jpg'
    ]
    WHERE id = v_id;
    RAISE EXCEPTION 'campgrounds_photos_cap_chk should reject 13 photos';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  -- Prefix validation on the RPC (park-scoped gallery path).
  UPDATE public.campgrounds SET photos = '{}'::text[] WHERE id = v_id;

  BEGIN
    PERFORM public.append_campground_photo(
      v_id,
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/cover/not-gallery.jpg'
    );
    RAISE EXCEPTION 'append_campground_photo should reject a cover URL';
  EXCEPTION
    WHEN check_violation THEN
      IF SQLERRM NOT LIKE '%park_media_campground_photo_invalid%' THEN
        RAISE;
      END IF;
  END;

  IF v_other IS NOT NULL THEN
    v_bad := v_project || '/storage/v1/object/public/park-media/'
      || v_other::text || '/gallery/other-park.jpg';
    BEGIN
      PERFORM public.append_campground_photo(v_id, v_bad);
      RAISE EXCEPTION 'append_campground_photo should reject another park prefix';
    EXCEPTION
      WHEN check_violation THEN
        IF SQLERRM NOT LIKE '%park_media_campground_photo_invalid%' THEN
          RAISE;
        END IF;
    END;
  END IF;

  -- Happy path append + remove.
  v_photos := public.append_campground_photo(v_id, v_url);
  IF v_photos IS DISTINCT FROM ARRAY[v_url] THEN
    RAISE EXCEPTION 'append_campground_photo did not return the gallery URL';
  END IF;

  v_photos := public.remove_campground_photo(v_id, v_url);
  IF v_photos IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'remove_campground_photo did not clear the gallery URL';
  END IF;
END;
$$;

ROLLBACK;
