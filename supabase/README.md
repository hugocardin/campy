# Supabase (Campy)

Schema and RLS currently live primarily in the hosted Supabase project. This folder starts committing reviewable SQL so policies do not drift from git.

**Guest search geocoder (#24):** Photon (Komoot) — see `probes/search-v2-place-unaccent.md`. Optional `PHOTON_API_URL`; no API key.

**Park media (Phase C):** public Storage bucket `park-media` + `campgrounds.cover_photo` + `campgrounds.photos` + `sites.photos` — see `probes/park-media-storage.md` and migrations `20261125025950_park_media_storage.sql` / `20261223011500_campground_gallery_slice1.sql`. Orphan cleanup: admin sweep + periodic cron on `/api/cron/park-media-orphan-sweep` (enable steps + `CRON_SECRET` in that probe). Gallery URLs in `campgrounds.photos` are referenced so they are never swept.

**Pending booking holds (#82):** `bookings.hold_expires_at` + `cancel_expired_booking_holds` sweeper on `/api/cron/booking-hold-sweep` (same `CRON_SECRET` as park-media). See `probes/bookings-hold-82.md`.

**Confirmation-email retry (#93):** `/api/cron/booking-confirmation-email-sweep` re-invokes `send-booking-confirmation` for confirmed rows with `confirmation_email_sent_at IS NULL` (recency + attempt cap). Soft-fails without Resend (D9). See `probes/booking-confirmation-email-retry-93.md`.

**Park-ops booking notifications (#196 slice 2):** On confirm, `send-park-ops-email` emails the park owner and campground admins (`en`/`fr`/`es` by `notification_preferences` locale if set). Daily `/api/cron/arrivals-digest` lists that day's confirmed arrivals and skips parks with none. Mail errors never block confirmation. Guest confirmation mail and its retry cron are unchanged. See `probes/park-ops-booking-notifications-196.md`.

**Guest ↔ park messaging (#191 slice 1):** `message_threads` + `messages` with RLS and start/post/list RPCs in `migrations/20261224030000_messaging_slice1.sql`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/messaging_smoke.sql` (local/disposable DB only).

**Messaging pagination (#216):** keyset inbox pages (25) and thread pages (50) in `migrations/20261224080000_messaging_pagination.sql`. Apply after merge; do not apply from the PR.

**Park-ops booking site move (#222):** `list_booking_site_move_candidates`, `move_booking_site`, and `booking_site_moves` audit rows in `migrations/20261224110000_park_ops_move_booking_site.sql`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/booking_site_move_smoke.sql` (local/disposable DB only).

**Seasonal camping (#193 slice 1):** site stay mode, `campground_seasons`, season-total rates, renewal holds, and an empty `booking_payment_schedules` table in `migrations/20261224120000_seasonal_camping_slice1.sql`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/seasonal_smoke.sql` (local/disposable DB only).

**Seasonal camping (#193 slice 2):** guest seasonal search, park seasonal view, and `create_seasonal_booking` in `migrations/20261224130000_seasonal_camping_slice2.sql`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/seasonal_guest_smoke.sql` (local/disposable DB only). The seasonal rate is a season total. The season end date is inclusive.

**Cancel confirmed bookings (#233):** guests cancel their own upcoming confirmed booking; park owner, support admin, and platform admin cancel from the park-ops Bookings tab with a required reason. Audit rows live in `booking_cancellations` (`migrations/20261224150000_cancel_confirmed_bookings.sql`). Park cancel emails the guest through `send-booking-cancellation` in `en` / `fr` / `es`; mail errors never undo the cancellation. Apply after merge; do not apply from the PR. Deploy `send-booking-cancellation` after merge. SQL checks: `supabase/tests/booking_cancel_smoke.sql` (local/disposable DB only). No refunds.

**Same-day turnover (#236):** campground `same_day_turnover` (default true) in `migrations/20261224220000_same_day_turnover.sql`. When off, no two live bookings on a site may share a calendar day, including check-in and checkout. The buffer day is not charged. Existing bookings stay valid; park ops can read `campground_has_shared_turnover_day`. Custom SQLSTATE `U0007` maps to `DB_SAME_DAY_TURNOVER`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/same_day_turnover_smoke.sql` (local/disposable DB only). Leave issue 236 open.

**In-app notifications (#235):** `notifications`, `user_notification_preferences`, and platform-admin `notification_event_types` with audit rows in `migrations/20261224210000_in_app_notifications.sql`. Signed-in users get a header bell, unread count, and a settings grid for in-app and email per event. Park cancellation and site move stay critical (always both channels) unless a platform admin turns critical off. The #191 new-message email alert is the email toggle for `new_message`. Apply after merge; do not apply from the PR. Deploy `send-notification-email` after merge, and redeploy `send-message-alert`, `send-park-ops-email`, and `send-booking-cancellation` so they honor the new channel checks. SQL checks: `supabase/tests/notifications_smoke.sql` (local/disposable DB only).

**Owner plans and pay-at-park (#231):** `owner_plans`, `owner_plan_fees` (placeholder seeds), `deposit_refund_rules`, campground `plan_code` / `payment_mode`, and booking deposit amounts in `migrations/20261224200000_owner_plans_pay_at_park.sql` and `migrations/20261224201000_owner_plans_pay_at_park_rpcs.sql`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/owner_plans_pay_at_park_smoke.sql` (local/disposable DB only). No Stripe checkout.

**Guest booking assistant (#90 slice 3):** signed-in streaming chat at `/assistant`. Daily cap defaults to 30 (`GUEST_ASSISTANT_DAILY_CAP`). Model defaults to `grok-4-1-fast-non-reasoning` (`XAI_GUEST_MODEL`). Requires `XAI_API_KEY`. Usage table and claim RPCs are in `migrations/20261224140000_guest_assistant_slice3.sql`. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/guest_assistant_smoke.sql` (local/disposable DB only). Tools use the guest session and existing search, quote, availability, and pending-hold RPCs. The assistant never confirms a booking or takes payment.

**New-message email alerts (#191 slice 2):** `profiles.email_on_new_message` (default true) in `migrations/20261224060000_message_email_alerts.sql`. After a guest or park manager sends a message, `send-message-alert` emails the other party only when that recipient's setting is on. Mail errors never block the send. App host does not need `RESEND_*`. Apply the migration and deploy `send-message-alert` after merge. SQL checks: `supabase/tests/message_email_alerts_smoke.sql` (local/disposable DB only).

**Per-park timezone (#199 slice 2):** `campgrounds.timezone` (IANA, default `America/Toronto`, DB check) in `migrations/20261224050000_campground_timezone.sql`. Apply after merge; do not apply from the PR.

**Spanish locale (#190):** UI and transactional emails support `es` alongside `en` and `fr`. `bookings.confirmation_locale` accepts `es` in `migrations/20261224070000_bookings_confirmation_locale_es.sql`. Apply after merge; do not apply from the PR. Static message catalogs live in `messages/es/`.

**Preferred language (#242):** `profiles.preferred_locale` (`en` / `fr` / `es`) in `migrations/20261227020000_preferred_locale.sql`. Header language switcher writes the profile when signed in. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/preferred_locale_smoke.sql` (local/disposable DB only). Leave issue 242 open.

**Security advisor function grants (#198):** `anon` and `authenticated` lose EXECUTE on `release_expired_seasonal_renewal_holds(integer)`, `_campy_cancel_deposit_refundable(bookings, text)`, `release_expired_seasonal_renewal_holds_for_site(uuid)`, and `seasonal_effective_rate(uuid, uuid)` in `migrations/20261229050000_revoke_server_only_function_execute.sql`. The same client revoke, plus `service_role` EXECUTE, applies to `campground_local_date(uuid)`, `campy_plan_commission(text, text, numeric)`, `campy_booking_payment_amounts(text, text, numeric, text)`, `seasonal_renewal_hold_is_live(uuid)`, and `seasonal_window_is_free(uuid, date, date)` in `migrations/20261229053000_revoke_definer_helper_execute.sql`. `anon` also loses EXECUTE on the park-ops RPCs `confirm_seasonal_renewal(uuid)`, `release_seasonal_renewal(uuid)`, `rollover_seasonal_renewals(uuid, uuid)`, and `list_seasonal_roster(uuid)` in `migrations/20261230120000_revoke_park_ops_seasonal_rpc_anon_execute.sql`; `authenticated` and `service_role` keep EXECUTE so park operators can still call them. Cron, cancel, booking writes, and seasonal search keep working through `service_role` and the SECURITY DEFINER caller RPCs. The smoke also fails if a public function, including SECURITY INVOKER helpers and trigger functions and excluding extension members, is executable by `anon` outside the guest allowlist, or if a public SECURITY DEFINER function, excluding trigger returns, is executable by `authenticated` outside the signed-in allowlist. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/security_advisor_smoke.sql` (local/disposable DB only). Leave issue 198 open.

**Default anon function grants (#249):** a new `public` function no longer gets `anon` EXECUTE. `migrations/20261230130000_stop_default_anon_function_execute.sql` revokes the global `PUBLIC` default and the per-schema `anon` default for functions created by `postgres`, and grants `anon` EXECUTE only on the guest allowlist. A guest-facing RPC, or an INVOKER helper that guest SQL calls, needs an explicit `GRANT EXECUTE ... TO anon`, and its signature goes on `v_guest_allowlist` in the smoke test. The migration list is the historical grant set from this change. `CREATE OR REPLACE` keeps existing grants, but `DROP` + `CREATE` applies the defaults again, so re-grant `anon` explicitly afterwards when guests need it. `service_role` default EXECUTE is unchanged. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/security_advisor_smoke.sql` (local/disposable DB only). Leave issues 198 and 249 open.

**Default client grants on new public objects (#251):** a new `public` table, view, materialized view, or sequence is not granted to `anon` by default, and a new `public` function is not granted to `authenticated` by default. `migrations/20261230140000_stop_default_anon_table_grants.sql` revokes those per-schema defaults for objects created by `postgres`. Default privileges `ON TABLES` cover tables, views, and materialized views. A new guest-readable or guest-writable table or view needs an explicit `anon` grant, plus `USAGE` on its serial sequence when guests insert. `IDENTITY` columns do not need the sequence grant. Grant `authenticated` EXECUTE on a signed-in RPC or RLS helper. `CREATE OR REPLACE` keeps existing function and view grants, but `DROP` + `CREATE` applies the defaults again. `DROP` + `CREATE` of a guest view or materialized view, such as `v_campgrounds`, needs `GRANT SELECT ... TO anon` again. A recreated signed-in function needs its client EXECUTE granted again. Default `authenticated` and `service_role` grants on new tables and sequences, and default `service_role` EXECUTE on new functions, stay in place. Existing tables, views, sequences, and functions keep their current grants. The smoke fails if a listed guest-readable relation, or a column grant a guest read needs, loses `anon` SELECT. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/security_advisor_smoke.sql` (local/disposable DB only). Leave issues 198, 249, and 251 open.

**Pre-payment database cleanup (#250):** `migrations/20261230150000_pre_payment_database_cleanup.sql` drops unused `update_timestamp()`, `campground_has_matching_site(...)`, and `is_valid_listing_postal(text, text)`, drops redundant `bookings_site_idx`, adds six foreign-key indexes, adds non-negative CHECKs on `bookings.total_price`, `bookings.commission_amount`, and `sites.price_per_night_base`, rewrites the `commission_types` SELECT policy to evaluate `current_user_role_code()` once per statement, revokes `authenticated` and leftover `PUBLIC` EXECUTE on 17 trigger functions while `service_role` keeps EXECUTE, and enables RLS on `owners_stripe` when that table exists. Guest allowlist and catalog guard stay on `v_guest_allowlist` and do not name the dropped functions. Apply after merge; do not apply from the PR. SQL checks: `supabase/tests/security_advisor_smoke.sql`, `supabase/tests/age_bands_smoke.sql`, and `supabase/tests/country_config_smoke.sql` (local/disposable DB only). Leave issues 250, 249, and 198 open.

## Auth redirect allow-list (D6.1 sign-up `emailRedirectTo`)

When **Confirm email** is enabled, `authAction` sign-up passes
`options.emailRedirectTo` → `{NEXT_PUBLIC_SITE_URL}/auth/callback?redirect=…&locale=…`
(sanitized via `toSafeInternalHref`). The link origin is **only**
`NEXT_PUBLIC_SITE_URL` (no `localhost:3000` constant fallback) — never request
`Origin` / `Host` headers (those are client-influenced; a wildcard Redirect URL +
forged host could poison confirmation emails).

The callback:

- exchanges a PKCE `?code=` (default Confirm signup → ConfirmationURL flow), or
- `verifyOtp` when `token_hash` + `type=email|signup` are present (cross-device),
- then redirects to the locale-aware sanitized target on the **same host**
  that served the callback (forwarded host / request origin — so session cookies
  stay valid; not forced to `NEXT_PUBLIC_SITE_URL`). Forwarded headers are only
  trusted when a reverse proxy **overwrites** them (Vercel does); self-hosted
  deploys must sit behind such a proxy.

**Dashboard (required before relying on confirmation links):**

1. [Authentication → URL Configuration](https://supabase.com/dashboard/project/_/auth/url-configuration)
2. Set **Site URL** to the production origin (same value as `NEXT_PUBLIC_SITE_URL`).
3. Add to **Redirect URLs** (prefer exact paths over broad wildcards):
   - `https://your.domain/auth/callback**`
   - Local: `http://localhost:3000/auth/callback**`

Without the allow-list entry, GoTrue ignores `emailRedirectTo` and falls back to
**Site URL**, which drops the `redirect` query (book dates / search filters).
Confirmation-disabled projects never hit this path (sign-up returns a session
immediately).

**`NEXT_PUBLIC_SITE_URL` per environment:** set it to the origin guests use for
that deploy. Locally, put `NEXT_PUBLIC_SITE_URL=http://localhost:3000` in
`.env.local` — without it, `emailRedirectTo` is omitted and confirmation links
drop book/search criteria (you'll see a `console.error` in the server log).
Preview deploys need the preview origin in that env var if you want preview
confirmation links; leaving production Site URL on a preview pod points emails
at production.

**PKCE same-browser limitation:** default ConfirmationURL + `exchangeCodeForSession`
needs the `code_verifier` cookie from the browser that signed up. Opening the
email on another device confirms the account in GoTrue but the exchange fails;
the callback then sends the guest to `/auth` with `reason=email-confirm-failed`
(criteria preserved) so they can sign in.

## OAuth sign-in (B7 Google and Facebook)

Email/password stays available. `oauthSignInAction` starts Supabase
`signInWithOAuth` for `google` or `facebook` only. `redirectTo` is the same
`/auth/callback` URL as email confirmation, plus `flow=oauth`, with the
sanitized post-auth `redirect` (including `/profile/bookings`) and `locale`.
Origin is `NEXT_PUBLIC_SITE_URL` only. Without that env var, OAuth start fails
closed instead of guessing a host.

The existing `/auth/callback` route exchanges the PKCE `code`, then:

- sends a live guest to the sanitized target
- signs out and returns to `/auth?reason=account-deleted` when
  `profiles.deleted_at` is set (or Auth reports a banned user)

First-time OAuth users do **not** get a second profile path. The existing
`handle_new_user` trigger inserts `profiles` with the default `user` role on
`auth.users` insert. Returning guests keep the same `auth.users` id, so
`ON CONFLICT DO NOTHING` does not create another profile. Supabase automatic
identity linking attaches a Google/Facebook identity to an existing confirmed
email user with the same address, which is what keeps email accounts from
being duplicated.

**Dashboard (a person must finish this; the app cannot enable providers):**

1. Keep the Redirect URLs from the D6.1 section (`…/auth/callback**`).
2. [Authentication → Providers](https://supabase.com/dashboard/project/_/auth/providers): enable **Google** and **Facebook**.
3. Google Cloud OAuth client (Web): authorized JavaScript origins = app origins;
   authorized redirect URI = `https://<project-ref>.supabase.co/auth/v1/callback`.
   Paste Client ID and secret into the Google provider.
4. Meta / Facebook Login: Valid OAuth Redirect URI = the same Supabase
   `/auth/v1/callback`. Paste App ID and secret into the Facebook provider.
   Request `email` and `public_profile`.
5. Leave automatic identity linking on so a confirmed email account and a later
   Google/Facebook sign-in with that email stay one user.

Until those provider credentials exist, the auth page still shows the buttons,
and starting OAuth returns a provider error.

## CAPTCHA on password auth (B8 Cloudflare Turnstile)

Password sign-up, sign-in, password-reset request, and new-password submit show
a Cloudflare Turnstile widget and pass the unused token to Supabase Auth.
Sign-up and sign-in send `options.captchaToken`. Reset request sends
`captchaToken` on `resetPasswordForEmail`. New-password submit sends
`gotrue_meta_security.captcha_token` with `PUT /auth/v1/user`. Google /
Facebook OAuth does **not** render the widget and does **not** send a token.
The app does **not** call Cloudflare `siteverify`; GoTrue is the sole verifier
so the single-use token is not consumed twice.

Missing site key or token blocks those password forms with a localized
`en` / `fr` error. When Supabase Auth CAPTCHA is enabled, a failed token is
rejected by GoTrue and mapped to the same localized failure. The sanitized
post-auth `redirect` is unchanged.

Sign-in uses Turnstile `appearance: "interaction-only"` so existing users stay
low-friction unless Cloudflare asks for a challenge. Sign-up, forgot-password,
and reset-password keep the visible managed widget.

**App env (required for password auth; never commit real secrets):**

| Name | Where | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | App host (public) | Widget site key. Unset → password sign-up, sign-in, and reset fail closed with a clear error; the challenge is not skipped. |

The Turnstile **secret** is stored in Supabase Auth, not on the app host.

**Local / CI test keys** (Cloudflare dummy keys; public; never use in production):

| Purpose | Site key | Secret (Supabase Auth) |
| --- | --- | --- |
| Always passes | `1x00000000000000000000AA` | `1x0000000000000000000000000000000AA` |
| Always fails | `2x00000000000000000000AB` | `2x0000000000000000000000000000000AA` |

Put the always-pass site key in `.env.local` for local password auth. CI sets
the same dummy site key so the build still sees a widget key. Dummy sitekeys
work on `localhost`. Paste the matching dummy secret into Supabase Auth when
Attack Protection is enabled for local testing. See
[Turnstile testing](https://developers.cloudflare.com/turnstile/troubleshooting/testing/).

**Dashboard (a person must finish this):**

1. [Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile): create a widget. Copy the site key into `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Allow the production hostname and, for local real keys, `localhost`.
2. [Authentication → Attack Protection](https://supabase.com/dashboard/project/_/auth/protection) (Bot and Abuse Protection): choose Cloudflare Turnstile, paste the widget secret, and **enable** CAPTCHA protection. Until that toggle is on, GoTrue ignores `captchaToken` and a direct `POST /auth/v1/signup` is not CAPTCHA-gated. Campy password forms still require a widget token.

Until `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set, password sign-up, sign-in, and
password reset show the not-configured error and those requests are refused.
OAuth is unchanged.

**Optional cross-device (token hash):** keep the default ConfirmationURL (PKCE)
unless you need phone/other-browser confirm. If you switch the Confirm signup
template, `{{ .RedirectTo }}` must already be the full callback URL with a query
string (`…/auth/callback?redirect=…&locale=…`). Then:

```html
<!-- Requires Redirect URLs allow-list + emailRedirectTo always set -->
<a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email"
  >Confirm email address</a
>
```

Do **not** append `&token_hash=…` when RedirectTo may be bare Site URL (allow-list
miss or omitted `emailRedirectTo`) — that yields `https://host&token_hash=…` and
breaks every confirmation. Prefer `type=email` over deprecated `signup`. The
callback accepts `recovery` for password reset and still rejects `magiclink`
and other unused OTP types. Recovery links land on `/auth/reset-password` with
the sanitized `redirect` preserved.

## Layout

| Path | Purpose |
| --- | --- |
| `migrations/` | Ordered SQL migrations (apply in filename order) |
| `probes/` | Manual verification notes / SQL checklists |
| `tests/` | DB smoke scripts + local PostGIS fixtures (see `probes/search-rpc-sort-smoke-107.md`) |
| `functions/` | Edge Functions (D7 `send-booking-confirmation` + #196 `send-park-ops-email`) |

There is no full CLI project yet (`config.toml` optional). Prefer **one** apply path per migration to avoid history drift.

### Naming rule (avoid version drift)

When applying via MCP `apply_migration`, Dashboard SQL Editor, or any path that stamps its own version into `supabase_migrations.schema_migrations`: **apply first**, then name the local file from the version `list_migrations` / `schema_migrations` returns. Never invent the `YYYYMMDDHHMMSS` timestamp by hand — that is what produced the rename syncs in #64 / #65 / #68. File bodies in `migrations/` are git-canonical; live `statements` may differ for pre-#68 files (post-apply comments / consolidated follow-ups) — known and accepted.

### Transactions

Prefer wrapping each script in one `BEGIN`…`COMMIT` so a partial apply rolls back. Some apply paths already wrap the script; when they do, an explicit transaction in the file is aspirational / documentation, not a second nested boundary.

## Apply path (pick one)

### A. Supabase Dashboard SQL Editor (current default)

1. Open Campy in [Supabase Dashboard](https://supabase.com/dashboard) → **SQL** → New query.
2. **Before apply:** snapshot existing policies (paste into PR / notes). Example for catalog RLS:

   ```sql
   SELECT tablename, policyname, cmd, roles, qual, with_check
   FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN (
       'amenity_categories', 'amenities', 'campgrounds', 'sites',
       'campground_amenities', 'site_amenities', 'site_types'
     )
   ORDER BY tablename, policyname;
   ```

   For profiles / user_roles, see the snapshot queries in `probes/profiles-user-roles-rls.md`.

3. Paste the full contents of the next unapplied file under `migrations/` (apply in filename order).
4. Run it. Prefer one `BEGIN`…`COMMIT` in the script (see Transactions above). Watch `NOTICE` lines for every dropped policy name.
5. Rename the local file to the version recorded in `schema_migrations` (see Naming rule).
6. If you later adopt the Supabase CLI, mark each SQL-Editor-applied version so `db push` does not re-run it:

   ```bash
   npx supabase init   # once, if you want config.toml + CLI workflow
   npx supabase link --project-ref <project-ref>
   npx supabase migration repair --status applied 20261031030842
   npx supabase migration repair --status applied 20261031035111
   ```

   Without `repair`, a later `db push` would re-execute the file (idempotent today, but it re-drops/recreates policies and would wipe hand-edits made since).

### B. Supabase CLI only

```bash
npx supabase init
npx supabase link --project-ref <project-ref>
npx supabase db push
```

Do **not** mix “SQL Editor apply” and “`db push`” for the same version unless you `migration repair` as above.

### Local / preview repair after version sync (#68)

Hosted Campy already uses the live versions below. If a local `supabase start` DB, preview branch, or teammate DB applied a file under an old repo timestamp, repair after pulling the rename. Use `--local` for `supabase start` (shown below); for a preview branch use `--db-url <preview url>` instead of `--local`. Without a target flag, `migration repair` hits the linked hosted project.

```bash
# protect_site_type_codes (#66 → live)
npx supabase migration repair --local --status reverted 20261125183000
npx supabase migration repair --local --status applied 20261125182821

# remaining history sync (old repo timestamp → live)
npx supabase migration repair --local --status reverted 20261116062701 && npx supabase migration repair --local --status applied 20261116062709
npx supabase migration repair --local --status reverted 20261116064012 && npx supabase migration repair --local --status applied 20261116063554
npx supabase migration repair --local --status reverted 20261116064530 && npx supabase migration repair --local --status applied 20261116064207
npx supabase migration repair --local --status reverted 20261116135025 && npx supabase migration repair --local --status applied 20261116135119
npx supabase migration repair --local --status reverted 20261116140131 && npx supabase migration repair --local --status applied 20261116140211
npx supabase migration repair --local --status reverted 20261116154127 && npx supabase migration repair --local --status applied 20261116154552
npx supabase migration repair --local --status reverted 20261116155256 && npx supabase migration repair --local --status applied 20261116155510
npx supabase migration repair --local --status reverted 20261116155730 && npx supabase migration repair --local --status applied 20261116155733
npx supabase migration repair --local --status reverted 20261116160012 && npx supabase migration repair --local --status applied 20261116155939
npx supabase migration repair --local --status reverted 20261116160145 && npx supabase migration repair --local --status applied 20261116160126
npx supabase migration repair --local --status reverted 20261116162000 && npx supabase migration repair --local --status applied 20261116161614
npx supabase migration repair --local --status reverted 20261116162530 && npx supabase migration repair --local --status applied 20261116162158
npx supabase migration repair --local --status reverted 20261125032045 && npx supabase migration repair --local --status applied 20261125031840
npx supabase migration repair --local --status reverted 20261125033810 && npx supabase migration repair --local --status applied 20261125033936
npx supabase migration repair --local --status reverted 20261125044000 && npx supabase migration repair --local --status applied 20261125034720
```

## Admin catalog RLS (`20261031030842_admin_catalog_rls.sql`)

**Tables:** `amenity_categories`, `amenities`, `campgrounds`, `sites`, `campground_amenities`, `site_amenities`, `site_types`

**Policies:**

| Relation | SELECT | Writes |
| --- | --- | --- |
| Lookups + junctions | open (`anon`/`authenticated`) | `is_platform_admin()` |
| `campgrounds` | **split:** anon `active`; authenticated `active OR is_platform_admin()` | `is_platform_admin()` |
| `sites` | **split:** anon parent-active; authenticated parent-active OR admin | `is_platform_admin()` |

Write policies (and authenticated SELECT admin branches) use `(SELECT public.is_platform_admin())` (initPlan once per statement). Anon SELECT policies never call the function.

**Helper:** `public.is_platform_admin()` — `SECURITY DEFINER`, `search_path = ''`, `EXECUTE` for `authenticated` only (`REVOKE` from `PUBLIC` and `anon`).

**Views:**

- `v_campgrounds` — **unchanged** (migration does not `ALTER` it). Snapshot `reloptions` / `pg_get_viewdef` before apply.
- `v_campgrounds_admin` — direct `SELECT` revoked from `anon`/`authenticated` (no `security_invoker` flip); app reads via `get_campgrounds_admin(p_id uuid DEFAULT NULL)` RPC (`42501` if not platform_admin; `ORDER BY name`).

**owner_id on active parks:** intentionally still readable by anon on the base table (UUID only; not treated as secret). Column revoke deferred unless product says otherwise.

**Dependency:** admin catalog RLS trusts `profiles.role_id` / `user_roles` protection from `20261031035111_profiles_user_roles_rls.sql` (column grants + `set_user_role` + trigger).

After applying, walk through `probes/admin-catalog-rls.md`.

## Bookings (`20261128233404` → `20261128233902` → `20261128234324`)

Phase D readiness ([#55](https://github.com/hugocardin/campy/issues/55)). Applied live. Keep `20261128233404` as the live-applied body; later files converge.

| Actor | SELECT | INSERT / UPDATE / DELETE |
| --- | --- | --- |
| `anon` | none (`REVOKE ALL`) | none |
| auth guest | own (`user_id = auth.uid()`); columns omit commission + Stripe | none — Phase D RPC / `service_role` |
| park owner | owned sites (`my_owned_site_ids()`); same column allow-list | none (Phase E RPC for commission if needed) |
| `platform_admin` | all rows; same column allow-list via JWT | none via client grants (`service_role` / future admin RPC) |

Schema: `user_id` NOT NULL + FK → `profiles(id)` **ON DELETE RESTRICT** (intentional; see [#80](https://github.com/hugocardin/campy/issues/80)). `CHECK (check_out > check_in)`. Overlap `EXCLUDE` `bookings_no_overlap` (`btree_gist`; pending/confirmed only; half-open `[check_in, check_out)`) — [#80](https://github.com/hugocardin/campy/issues/80) / `20261129001925` + pre-check rebuild `20261129005404` (#82). App maps `23P01` → `DB_DATES_UNAVAILABLE` **only when** the message names `bookings_no_overlap` (other exclusions → generic). Pending holds: `hold_expires_at` (stub 30 min via trigger until create RPC), open-pending cap 3 / user (`U0002`), sweeper `cancel_expired_booking_holds` (#82 / `20261129005356`). Helper `my_owned_site_ids()` — `SECURITY DEFINER`, `search_path = ''`, `EXECUTE` for `authenticated` only.

**Custom SQLSTATEs** (Campy-defined; do not reuse without updating the app map + this table):

| SQLSTATE | Raised by | App `DbErrorCode` |
| --- | --- | --- |
| `U0001` | `bookings_require_live_guest` (soft-deleted guest) | `DB_ACCOUNT_DELETED` |
| `U0002` | `bookings_pending_hold_guard` (open pending cap) | `DB_TOO_MANY_PENDING_HOLDS` |
| `U0003` | `site_availability_blocks_refuse_live_bookings` | `DB_AVAILABILITY_BLOCK_HAS_BOOKINGS` |
| `U0004` | `bookings_refuse_blocked_dates` | `DB_DATES_UNAVAILABLE` |
| `U0005` | `campground_reviews_*` / `campground_review_flags_*` (DETAIL varies) | `DB_REVIEW_NOT_ELIGIBLE` / `DB_REVIEW_OWN_PARK` / `DB_REVIEW_FLAG_NOT_ALLOWED` |
| `U0006` | `campground_review_flags` rate limit (`flag_rate_limited`) / owner-hide audit cap (`hide_rate_limited`) | `DB_REVIEW_FLAG_RATE_LIMITED` / `DB_REVIEW_HIDE_RATE_LIMITED` |
| `U0007` | `bookings_refuse_same_day_turnover` / create, seasonal, and site-move RPCs when `same_day_turnover` is off | `DB_SAME_DAY_TURNOVER` |

Built-in codes the app also maps for bookings: `23P01` + message contains `bookings_no_overlap` → `DB_DATES_UNAVAILABLE`; `23P01` + `site_availability_blocks_no_overlap` → `DB_AVAILABILITY_BLOCK_OVERLAP`; FK miss on `user_id` → `23503` / `DB_INVALID_REFERENCE`.

**Account deletion** (one server action / route; `anonymize_profile_for_deletion` is **service_role only** — `20261129002624` + `profiles_anonymize_drop_guc`):

1. Call `rpc('anonymize_profile_for_deletion', { p_user_id })` (strips profile PII, sets `deleted_at`, demotes to `user`, tombstone email via `_campy_anonymized_email`).
2. Auth Admin API on the same user: set email to the **same** tombstone with `email_confirm: true` (avoid confirmation mail to `.invalid`); clear `phone` / `raw_user_meta_data` (OAuth name/avatar); ban the user; revoke sessions / refresh tokens. Keep the `auth.users` row — do **not** `deleteUser` when booking history must stay (CASCADE → profiles → bookings RESTRICT / BEFORE DELETE trigger).
3. If step 2 fails after step 1: profile is already tombstoned (safe); retry Auth scrub/ban. Do not leave an anonymized-but-unbanned session.
4. Access JWTs can remain valid until `exp` after ban — Phase D write RPCs must gate with `_campy_write_caller_allowed()` (`trusted writer OR` live JWT via `_campy_caller_is_live()`). Do not call `_campy_caller_is_live()` alone for service_role/cron paths (`auth.uid()` is NULL → false). RPCs that take `p_user_id` should also call `_campy_profile_is_live` (service_role EXECUTE only — not a client probe). Table trigger `trg_bookings_require_live_guest` enforces live guests on every INSERT/UPDATE OF `user_id` (`FOR SHARE` vs anonymize): missing profile falls through to FK `23503`; soft-deleted raises **`U0001`** → app `DB_ACCOUNT_DELETED`. Booking (and other write) actions must call `redirectIfAccountDeleted` / `signOutDeletedAccount` (`lib/bookings/account-deleted.ts`) so the session is cleared server-side — copy is “This account has been deleted.” (#82).

Dashboard `auth.admin.deleteUser` alone is the wrong path when bookings exist.

**Client queries:** authenticated has **column-level** SELECT only (`20261128234324` + `hold_expires_at` in `20261129005356`). Do **not** use `.select('*')` — PostgREST expands `*` to every column and fails with `42501` on ungranted ones. Use `BOOKING_GUEST_COLUMNS` / `BOOKING_GUEST_SELECT` from `data/bookings/guest-columns.ts` (keep in sync when adding columns or extending the grant).

Probes: `probes/bookings-rls.md`, `probes/bookings-overlap-80.md`, `probes/bookings-hold-82.md`.

## Site availability blocks (`20261129211038` + review `20261129211745`)

Owner/admin calendar for nights a site must not accept guest bookings (Phase D4 / [#86](https://github.com/hugocardin/campy/pull/86)). Applied live.

| Actor | SELECT | INSERT / UPDATE / DELETE |
| --- | --- | --- |
| `anon` | none | none |
| auth guest | none | none |
| park owner | owned sites (`my_owned_site_ids()`) | none until Phase E UI |
| `platform_admin` | all | all (D4 admin UI) |

Schema: `site_id` → `sites` **ON DELETE CASCADE**; half-open `[starts_on, ends_on)` (same as bookings `check_in`/`check_out`); optional trimmed `note` (≤500; `[[:cntrl:]]` forbidden); `created_by` always stamped from `auth.uid()` on INSERT (clients cannot spoof; NULL for system/service_role); `CHECK (ends_on - starts_on <= 1096)`. Overlap `EXCLUDE` `site_availability_blocks_no_overlap` (GiST / `btree_gist`) → app `DB_AVAILABILITY_BLOCK_OVERLAP`.

**Integrity (block ↔ booking):** triggers take `_campy_lock_site_availability(site_id)` then refuse (race closed under **READ COMMITTED** — Supabase default; D5 must not raise isolation):

- block overlapping pending/confirmed booking → **`U0003`** → `DB_AVAILABILITY_BLOCK_HAS_BOOKINGS`
- pending/confirmed booking overlapping a block → **`U0004`** → `DB_DATES_UNAVAILABLE` (invalid `check_out <= check_in` skips this trigger so `bookings_dates_chk` can raise)

**Helper:** `public.site_dates_blocked(site_id, check_in, check_out)` — `SECURITY DEFINER`, `search_path = ''`, **`EXECUTE` service_role only** (not authenticated — avoids RLS bypass). Returns **true** when a block overlaps **or** args are invalid (fail closed for D5 callers). **D5:** `create_booking` locks the site, releases overlapping expired holds (#84), calls `site_dates_blocked`, then INSERT; still map `bookings_no_overlap` `23P01` → `DB_DATES_UNAVAILABLE`. **D8:** guest search uses `search_private.site_stay_is_free(site_id, check_in, check_out)` (narrow SECURITY DEFINER boolean; not PostgREST-exposed; guest `USAGE` only on `search_private`, not `private`; requires active park; `status_id IN (1, 2)` matching `bookings_no_overlap` seed ids + blocks; expired holds ignored) from INVOKER `campground_matching_site_min_price` (also enforces `min_stay_nights`). Optional `check_in`/`check_out` on `search_campgrounds` / `_near`; URL keys `checkIn` + `lastNight` (inclusive). App omits invalid pairs from the URL; SQL normalizer fail-closes for direct RPC callers. Max nights: `booking_max_nights()` (= `BOOKING_MAX_NIGHTS`).

## Create booking (D5 / `20261201175114_create_booking_rpc`)

Guest writes are **SECURITY DEFINER RPCs** only (no PostgREST INSERT/UPDATE grants on `bookings`):

| RPC | Role | Behavior |
| --- | --- | --- |
| `create_booking(site, check_in, check_out, user?)` | `authenticated` + `service_role` | Pending hold; server-owned `total_price` / `status_id` / `commission_amount`. Gates via `_campy_write_caller_allowed` + `_campy_profile_is_live`. JWT forces `auth.uid()`; service_role may pass `p_user_id`. |
| `simulate_booking_payment(booking_id, success)` | **`service_role` only** | **Phase F Stripe stub.** App action verifies JWT ownership then calls admin client; requires `CAMPY_SIMULATED_PAYMENTS=1`. Returns `outcome` `confirmed` \| `payment_failed` \| `hold_expired`. App maps those to success / `BOOKING_PAYMENT_FAILED` / `BOOKING_HOLD_EXPIRED`. |
| `cancel_pending_booking_hold(booking_id)` | `authenticated` + `service_role` | Guest releases own pending hold (“Change dates”). `outcome` `cancelled_by_guest`, or `hold_expired` when TTL already passed. |

**App host env:** set `CAMPY_SIMULATED_PAYMENTS=1` to enable D5 hold + stub pay UI/actions. When unset, create/simulate actions refuse and the book page shows unavailable copy (no orphan pending holds).

Review follow-ups: `20261201180518_create_booking_review_fix`, `20261201181025_create_booking_review_followup`. Probe: `probes/create-booking-d5.md`.

## Booking confirmation emails (D7)

Edge Function `send-booking-confirmation` + Resend. App schedules it via
`after()` from `simulateBookingPaymentAction` only after
`outcome === "confirmed"` (never for pending holds). **Confirm always
succeeds** if Resend is unset or send fails (soft-log only). Phase F Stripe
webhook should reuse `lib/bookings/request-confirmation-email.ts`.

| Piece | Detail |
| --- | --- |
| Migrations | `20261201191229_bookings_confirmation_email_sent_at` + `20261201191747_bookings_confirmation_email_claim_locale` + `20261202052928_bookings_confirmation_email_retry` + `20261202164628_bookings_confirmation_email_retry_review_fix` — server-owned; **not** in `BOOKING_GUEST_COLUMNS` |
| Function | `supabase/functions/send-booking-confirmation` — `verify_jwt` pinned in `config.toml`; service_role Bearer (optional invoke secret). CI `deno check` uses Deno **2.1.4** (Edge Runtime compatible); **no** committed `deno.lock` (avoids lockfile v5 boot failures on older edge-runtime). |
| Idempotency | Claim row before Resend + Resend `Idempotency-Key: booking-confirmation/<id>` |
| Locale | `bookings.confirmation_locale` stamped at **create** (confirm fills only if still NULL); function builds from the row |
| Email | Guest `profiles.email`; park, site, location, check-in / last night / check-out, nights, party (adults, children with ages/bands, pets), and price lines (base lodging, child-age fees, pet fees, total) in `en` / `fr` |
| Retry (#93) | Cron `/api/cron/booking-confirmation-email-sweep` — 14-day `updated_at` recency + `check_out >= today`, attempt cap 8, atomic `record_confirmation_email_outcome`, 45s deadline/`deferred`; `resend_not_configured` does not burn attempts; HTTP 200 with `softFailed` when Resend unset. Primary schedule is **daily** (backoff constants apply to manual / future hourly runs). |

**Edge Function secrets** — **not required to merge D7 / #93** (parked as **D9**):

| Name | Required for merge? | Notes |
| --- | --- | --- |
| `RESEND_API_KEY` | no (D9) | Without it: `503 resend_not_configured`; guest confirm + #93 sweeper still succeed (soft) |
| `RESEND_FROM` | no | Default `Campy <onboarding@resend.dev>` (sandbox → account owner only). Set a verified domain for real guests. |
| `BOOKING_CONFIRMATION_INVOKE_SECRET` | no | If set, also accept `x-campy-booking-email-secret` (same value on the app host) |

**Parked (D9):** Resend account + Edge secrets. Sweeper is [#93](https://github.com/hugocardin/campy/issues/93).

Probes: `probes/booking-confirmation-email-d7.md`, `probes/booking-confirmation-email-retry-93.md`.

Platform admin UI: `/platformAdmin/campgrounds/[id]/sites/[siteId]/availability` (inclusive first/last night; stores exclusive `ends_on`).

Probe: `probes/site-availability-blocks.md`.

## Profiles / user_roles (`20261031035111_profiles_user_roles_rls.sql`)

**Apply after** `20261031030842` (`is_platform_admin()`).

| Relation | SELECT | Client writes | Role assignment |
| --- | --- | --- | --- |
| `profiles` | own row (`authenticated`) | `GRANT UPDATE` = **allow-list ∩ live** (`full_name`, `default_rig_length`, `preferred_rig_unit`, `preferred_site_type_id`, `email_booking_updates`); unexpected live cols → **RAISE**. Canonical helper: `private.grant_profiles_authenticated_update_allowlist(text[])` (`20261116140211_*`; `known_server_cols` includes `deleted_at` from `20261129001953`). `default_rig_length` is **feet** (COMMENT in `20261116062709_*`; metres convert at the app edge like `sites.max_rig_length`). `preferred_rig_unit` is `ft`/`m`/NULL (COMMENT + CHECK in `20261116135119_*`; NULL → locale fallback). `email_booking_updates` boolean NOT NULL DEFAULT true (B6 #100); Edge Function skips confirmation send when false. Legacy `notification_preferences` jsonb is not guest-writable. Legacy `bookmarked_campgrounds` uuid[] dropped in `20261206011000_*` for `campground_bookmarks` join. CHECKs + `trg_profiles_set_updated_at` in `20261116063554_*` (name 1–120 trimmed / NULL; rig `(0, 200]` / NULL; `updated_at` on every UPDATE; tightened in `20261116064207_*`). Account erasure: `anonymize_profile_for_deletion` (#80) — not hard-delete when bookings exist; also clears `campground_bookmarks`. | **`set_user_role(user_id, role_code)`** RPC (`SECURITY DEFINER`, `platform_admin` only). Own-only SELECT would make cross-user `PATCH` match 0 rows. |
| `campground_bookmarks` | own rows (`authenticated`) | `SELECT`/`DELETE` own rows; `INSERT` own rows **and** campground visible via `v_campgrounds` (active). No guest `UPDATE`. FK → `profiles` / `campgrounds` ON DELETE CASCADE. B6 / #100. | n/a |
| `user_roles` | `authenticated` only (not `anon`) | none — `REVOKE ALL` then no write grants | n/a |

**Defense in depth:** `BEFORE UPDATE` trigger `trg_restrict_profile_role_id_change` locks `id` / `email` / `role_id`. Trusted writers (`auth.role()` / jwt claims = `service_role`, or `session_user` ∈ (`postgres`,`supabase_admin`)) — **not** `supabase_auth_admin` generally. Email sync from GoTrue is allowed only when `session_user = supabase_auth_admin` and `profiles.email` matches normalized `auth.users.email`. Role changes: `is_platform_admin()` or trusted writer; last-admin via advisory xact lock then `COUNT` (no `FOR UPDATE`).

**Grants:** `REVOKE ALL` on both tables from `anon`/`authenticated`, then minimal grants (clears default `TRUNCATE` / `REFERENCES` / `TRIGGER` too). Column UPDATE = allow-list ∩ live `information_schema` columns; unexpected live cols abort apply.

**Signup / email sync:** `handle_new_user` (AFTER INSERT) and versioned `sync_email_on_update` (AFTER UPDATE OF email) share `_campy_normalize_profile_email` (NULL if nullable, else `id@no-email.invalid`; never `''`). Ignores `raw_user_meta_data`.

Migration inventories **live** `auth.users` triggers **before** recreating sync: RAISE if `on_auth_user_updated` points elsewhere; drop `handle_new_user` callers; then `CREATE OR REPLACE sync_email_on_update` (intentional email-only) + recreate companion + signup trigger. Idempotent for re-apply.

**Notes / failure modes:**

- Snapshot `information_schema.columns` / `pg_indexes` for `profiles.email` before apply (nullability + unique).
- After apply: probe Auth API email change (not SQL Editor) and confirm `profiles.email` matches.
- If `user_roles` has no `code = 'user'` row, **every signup fails closed** (`P0001`) — keep that seed row.
- After `REVOKE ALL … FROM anon` on `profiles`, confirm anon `GET /v_campgrounds` still works (view may join profiles as invoker).

**Replaces** live WITH CHECK-only policy `"Restrict role changes to platform_admin"`.

After applying, walk through `probes/profiles-user-roles-rls.md`.
