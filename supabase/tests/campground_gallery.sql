-- Issue 163 slice 1: gallery URL validation, append cap, orphan-sweep exclusion.
-- Run only against a disposable local DB after applying
-- 20261223011500_campground_gallery_slice1.sql. Do not run on the shared project.
--
-- Uses a transaction and rolls back. Requires existing campgrounds / profiles /
-- user_roles (demo catalog is enough). Trusted writer = table owner / SQL editor.
-- Owner assertions use SET LOCAL SESSION AUTHORIZATION authenticated so
-- session_user is not postgres (_campy_is_trusted_profile_writer keys off
-- session_user). SET LOCAL ROLE alone would leave the trusted-writer path on.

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
  v_owner uuid;
  v_owner_role integer;
  v_foreign_a text := 'https://cdn.example/gallery-foreign-a.jpg';
  v_foreign_b text := 'https://cdn.example/gallery-foreign-b.jpg';
  v_active boolean;
  v_detail text;
  v_updated integer;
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

  -- Re-appending a URL already stored at the cap must succeed and keep length 12.
  v_photos := public.append_campground_photo(v_id, v_photos[1]);
  IF cardinality(v_photos) <> 12 THEN
    RAISE EXCEPTION 'append_campground_photo consumed a cap slot for a duplicate URL';
  END IF;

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

  -- Percent-encoded traversal must not land in photos (orphan sweep fail-closed).
  BEGIN
    PERFORM public.append_campground_photo(
      v_id,
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/gallery/%2e%2e'
    );
    RAISE EXCEPTION 'append_campground_photo should reject percent-encoded ..';
  EXCEPTION
    WHEN check_violation THEN
      IF SQLERRM NOT LIKE '%park_media_campground_photo_invalid%' THEN
        RAISE;
      END IF;
  END;

  BEGIN
    PERFORM public.append_campground_photo(
      v_id,
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/gallery/sub%2fa.jpg'
    );
    RAISE EXCEPTION 'append_campground_photo should reject percent-encoded slash';
  EXCEPTION
    WHEN check_violation THEN
      IF SQLERRM NOT LIKE '%park_media_campground_photo_invalid%' THEN
        RAISE;
      END IF;
  END;

  -- Happy path append + idempotent re-append + remove.
  v_photos := public.append_campground_photo(v_id, v_url);
  IF v_photos IS DISTINCT FROM ARRAY[v_url] THEN
    RAISE EXCEPTION 'append_campground_photo did not return the gallery URL';
  END IF;

  v_photos := public.append_campground_photo(v_id, v_url);
  IF v_photos IS DISTINCT FROM ARRAY[v_url] THEN
    RAISE EXCEPTION 'append_campground_photo duplicated an already stored URL';
  END IF;

  v_photos := public.remove_campground_photo(v_id, v_url);
  IF v_photos IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'remove_campground_photo did not clear the gallery URL';
  END IF;

  -- Trusted writer may still change a protected field (restrict_campground_updates).
  SELECT c.active INTO v_active FROM public.campgrounds AS c WHERE c.id = v_id;
  UPDATE public.campgrounds SET active = NOT v_active WHERE id = v_id;
  UPDATE public.campgrounds SET active = v_active WHERE id = v_id;

  -- Non-platform park owner: protect trigger must reject invalid photos, keep
  -- remaining foreign URLs removable, and still reject nulls.
  SELECT ur.id INTO v_owner_role FROM public.user_roles AS ur WHERE ur.code = 'owner';
  IF v_owner_role IS NULL THEN
    RAISE EXCEPTION 'user_roles missing owner';
  END IF;

  SELECT c.owner_id INTO v_owner
  FROM public.campgrounds AS c
  INNER JOIN public.profiles AS p ON p.id = c.owner_id
  INNER JOIN public.user_roles AS r ON r.id = p.role_id
  WHERE c.id = v_id
    AND p.deleted_at IS NULL
    AND r.code = 'owner';

  IF v_owner IS NULL THEN
    v_owner := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    INSERT INTO auth.users (id, email)
    VALUES (v_owner, 'gallery-sql-owner@example.com')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.profiles (id, role_id, full_name, email)
    VALUES (
      v_owner,
      v_owner_role,
      'Gallery SQL Owner',
      'gallery-sql-owner@example.com'
    )
    ON CONFLICT (id) DO UPDATE
      SET role_id = EXCLUDED.role_id,
          deleted_at = NULL;
    UPDATE public.campgrounds SET owner_id = v_owner WHERE id = v_id;
  END IF;

  UPDATE public.campgrounds
  SET photos = ARRAY[v_foreign_a, v_foreign_b]
  WHERE id = v_id;

  PERFORM set_config(
    'request.jwt.claims',
    json_build_object('sub', v_owner::text, 'role', 'authenticated')::text,
    true
  );
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION authenticated';

  BEGIN
    UPDATE public.campgrounds
    SET photos = ARRAY[
      v_project || '/storage/v1/object/public/park-media/'
        || v_id::text || '/cover/not-gallery.jpg'
    ]
    WHERE id = v_id;
    RAISE EXCEPTION 'owner UPDATE should reject a non-gallery URL with photos_invalid';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
      IF v_detail IS DISTINCT FROM 'photos_invalid' THEN
        RAISE;
      END IF;
  END;

  BEGIN
    UPDATE public.campgrounds
    SET photos = ARRAY[NULL]::text[]
    WHERE id = v_id;
    RAISE EXCEPTION 'owner UPDATE should reject a null photo entry';
  EXCEPTION
    WHEN check_violation THEN
      NULL;
  END;

  UPDATE public.campgrounds
  SET photos = ARRAY[v_foreign_b]
  WHERE id = v_id;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 1 THEN
    RAISE EXCEPTION 'owner could not remove one foreign URL while another remains';
  END IF;

  SELECT c.photos INTO v_photos FROM public.campgrounds AS c WHERE c.id = v_id;
  IF v_photos IS DISTINCT FROM ARRAY[v_foreign_b] THEN
    RAISE EXCEPTION 'foreign URL removal left unexpected photos %', v_photos;
  END IF;

  EXECUTE 'RESET SESSION AUTHORIZATION';
  PERFORM set_config('request.jwt.claims', '', true);
END;
$$;

ROLLBACK;
