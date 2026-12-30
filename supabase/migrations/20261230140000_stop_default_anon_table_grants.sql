-- Issue 251: stop new public tables and sequences from being granted to
-- anon by default, and stop new public functions from giving authenticated
-- EXECUTE by default.
--
-- Role postgres has per-schema default privileges in public that grant
-- ALL on tables and sequences to anon, authenticated, and service_role,
-- and EXECUTE on functions to authenticated and service_role after #249.
-- This migration:
--   * ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE
--     ALL ON TABLES FROM anon
--   * ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE
--     ALL ON SEQUENCES FROM anon
--   * ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE
--     EXECUTE ON FUNCTIONS FROM authenticated
-- Default grants to authenticated and service_role on tables and sequences
-- stay in place. Default service_role EXECUTE on functions stays in place.
-- Existing tables, sequences, and functions keep their current grants.
-- A new table or sequence that guests must read, and a new signed-in RPC
-- or RLS helper, needs an explicit GRANT. DROP + CREATE applies the
-- defaults again, so grant again afterwards.
--
-- Defaults outside public are unchanged, except the global function
-- PUBLIC revoke already applied by #249. supabase_admin defaults are
-- out of scope. Leave issues 198, 249, and 251 open. Apply after merge.
-- Do not apply to shared/live Supabase from this PR.

BEGIN;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM authenticated;

COMMIT;
