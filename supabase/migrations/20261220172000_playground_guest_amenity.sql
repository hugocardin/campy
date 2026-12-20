-- Slice 3 popular filter: Playground is a park amenity guests can require.
-- Guest amenity search fail-closes unknown codes, so the catalog row must exist.
-- Parks may have zero amenities; this insert does not assign Playground to any park.

INSERT INTO public.amenities (code, category_id)
SELECT 'PLAYGROUND', c.id
FROM public.amenity_categories AS c
WHERE c.code = 'ACTIVITIES'
  AND NOT EXISTS (
    SELECT 1
    FROM public.amenities AS a
    WHERE public.amenity_code_canonical_key(a.code) = 'PLAYGROUND'
  );
