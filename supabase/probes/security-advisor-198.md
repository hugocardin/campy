# Probe: security advisor cleanups (#198)

Migration: `20261223210000_security_advisor_search_path.sql`

Do **not** apply this file to the shared Supabase project until the PR is merged.
Leave issue 198 open.

## After apply (SQL)

```sql
SELECT p.oid::regprocedure AS signature, p.proconfig
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    '_campy_booking_status_id',
    '_campy_normalize_owner_reply',
    'update_timestamp',
    'search_campgrounds',
    'search_campgrounds_near',
    'suggest_campgrounds'
  )
ORDER BY 1;
-- Expect each remaining signature proconfig to include search_path="" (or search_path=).
-- Expect no row for campground_text_matches: that helper is dropped after the
-- search RPCs inline the same unaccent ILIKE / <% predicate.

SELECT to_regprocedure('public.campground_text_matches(text,text,text,text,text)')
  AS campground_text_matches;
-- Expect NULL.

SELECT has_function_privilege('anon', 'public.current_user_role_code()', 'execute') AS anon_exec,
       has_function_privilege('authenticated', 'public.current_user_role_code()', 'execute') AS auth_exec;
-- Expect anon_exec = false, auth_exec = true.
```

Guest search / `v_campgrounds` as `anon` must still return active parks.
`npm run test:sql-smoke` covers this in `security_advisor_smoke.sql`.

## Auth dashboard (maintainer)

Leaked Password Protection is an Auth setting, not a migration.

1. Open the Campy project in the [Supabase Dashboard](https://supabase.com/dashboard/project/ccitrcywfpsowdzgovkt).
2. Go to **Authentication**.
3. Open the email/password strength controls (dashboard label is typically **Attack Protection**, or **Providers → Email**, depending on the current Auth UI).
4. Turn on **Prevent use of leaked passwords** / **Leaked password protection**.
5. Save.

This check uses HaveIBeenPwned and is available on the Pro Plan and above.
Existing users can still sign in with a previously accepted password; new
passwords and password changes are rejected when the password is known-leaked.

Do not change other Auth settings as part of this step.

## Advisors after apply

Re-run security advisors. These four `function_search_path_mutable` warnings
should be gone, including the one on `campground_text_matches` because that
function is dropped. The `anon` SECURITY DEFINER warning on
`current_user_role_code()` should be gone. `auth_leaked_password_protection`
clears only after the dashboard toggle.

Expected leftovers (out of scope for #198):

- PostGIS: `spatial_ref_sys` RLS disabled, `postgis` in `public`, `st_estimatedextent` SECURITY DEFINER grants
- Internal tables with RLS and no policies: `geocode_rate_buckets`, `photon_circuit_state` (deny-by-default)
- Remaining `anon` SECURITY DEFINER warnings on trigger functions:
  `campground_age_bands_enforce_coverage`,
  `campground_review_flags_before_insert`,
  `protect_campground_currency_change`,
  `restrict_campground_updates`,
  `sites_lock_campground_for_currency`.
  These return `trigger`. PostgreSQL rejects a direct call
  (`trigger functions can only be called as triggers`), and PostgREST cannot
  invoke them through `/rest/v1/rpc`. The advisor still flags `anon` EXECUTE,
  but they are not a guest RPC surface.
- Expected `authenticated` EXECUTE on Campy SECURITY DEFINER RPCs
