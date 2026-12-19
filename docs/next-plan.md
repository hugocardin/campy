# Campy — next steps (adjusted plan)

Based on: original `docs/plan.txt`, `docs/features.txt`, code status, and live Supabase probe (anon). Auth preference: **Supabase Auth** (not Clerk). Admin-first was intentional; guest discovery/booking still early is expected.

**Progress marks** (GFM-safe — avoid nested tildes in tables):

- plain = not started
- `~~text~~` = done on a branch (awaiting PR merge)
- ✅ = PR created and merged (link the PR)

**Item IDs:** each row is `PhaseLetterNumber: short title` (e.g. **D4: Availability model**). Use the ID when talking about work.

**Roles (do not drift):** `user` | `owner` | `admin` | `platform_admin`. **Owner** manages own park(s). **Admin** = same campground/site features as owner, for **any** park (support). **Platform admin** = full control (Hugo): lookups (site types, amenities, …), user/role tools, and anything else — not just park ops. See Phase E.

## Stack / plan drift (do not “fix” these)

| Original plan | Actual repo |
| --- | --- |
| Next 15 + Clerk + React Query | Next 16, Supabase Auth, Server Actions |
| English first, stub i18n | next-intl (`en-CA` / `fr-CA`) |
| Clerk middleware roles | `proxy.ts` + `profiles` / `user_roles` |
| Photos via Storage | `park-media` bucket + `sites.photos[]` + `campgrounds.cover_photo` (Phase C) |
| Bookings after MVP core | Empty `bookings` table (wire in Phase D) |

Keep current stack. Treat Clerk/React Query mentions in the old plan as obsolete.

## Already done (shrink / skip)

- App scaffold, Tailwind, shadcn, bilingual shell
- Supabase email/password auth, session, role gate for platform admin
- Platform admin CRUD: amenity categories, amenities, campgrounds (+ amenities, activate), sites (+ amenities, base price, min stay, rig length)
- Seeded lookups: 4 roles, 4 site types, amenities; sample BC campgrounds/sites
- Thin guest list from `v_campgrounds`

Admin polish that used to be “fix when nearby” is now **Phase A0** (do first). Profile Edit stays in Phase B.

---

## Phase A0 — Platform admin polish (✅ done — merged [#1](https://github.com/hugocardin/campy/pull/1))

**Goal:** Trustworthy campground/site management so seed/test data can be replaced with real catalog entries before guest discoverability.

| Work | Detail |
| --- | --- |
| ✅ **A0.1: Admin rough edges** | Amenity delete guard, rename `site-admin.ts.ts`, admin dashboard `"use client"` if needed |
| ✅ **A0.2: Service-role key locally** | `SUPABASE_SERVICE_ROLE_KEY` for owner picker / admin owner lookups |
| ✅ **A0.3: Activate demo data** | Enough **active** parks/sites for guest pages; keep ≥1 inactive (Moraine Lake) |
| ✅ **A0.4: Admin loop smoke-test** | Category → amenity → campground → sites after the rows above |

**Deferred from A0:** Site types admin UI — lookup already seeded (few stable options; unlikely to grow). Add later only if types need frequent edits without SQL.

**Skip for now (later phases):** Storage/photos (C), commission UI (C), owner self-serve (E), user/role management beyond what’s needed to assign owners.

**Done when:** A platform admin can create and maintain active parks/sites without relying on hand-seeded SQL; guest list would show real active rows.

### Follow-ups from PR [#1](https://github.com/hugocardin/campy/pull/1) (do after merge / before or early in Phase A)

Parked from review — **not** blocking A0 merge once the in-PR security fixes land:

| Work | Detail |
| --- | --- |
| ~~**A0.5: Atomic site amenities update**~~ | **Dropped**: empty amenities is valid (wild / unserviced sites) |
| ✅ **A0.6: Locale-aware revalidatePath** | Paths under `app/[locale]/...` — landed [#3](https://github.com/hugocardin/campy/pull/3) |
| ✅ **A0.7: Stop returning err.stack** | `handleUnexpectedError` — landed [#4](https://github.com/hugocardin/campy/pull/4) |
| ✅ **A0.8: Translated form field labels** | `COMMON_MISSING_FIELD` via labels, not raw columns — landed [#5](https://github.com/hugocardin/campy/pull/5) |
| ✅ **A0.9: Admin tables RLS** | Platform-admin even if an action is missed — landed [#6](https://github.com/hugocardin/campy/pull/6); applied live |
| ✅ **A0.10: Profiles RLS / roles** | Users cannot self-promote — verified live |
| ✅ **A0.11: In-repo DB migrations** | `profiles`/`user_roles` RLS, grants, signup trigger — landed [#7](https://github.com/hugocardin/campy/pull/7); applied live |
| ✅ **A0.12: Complete fr-CA messages** | Admin + guest namespaces — landed [#8](https://github.com/hugocardin/campy/pull/8) |
| ✅ **A0.13: GitHub Actions CI** | lint → tsc → test → build — landed [#9](https://github.com/hugocardin/campy/pull/9) |
| ✅ **A0.14: Fix TS2345 setError sites** | Landed in [#4](https://github.com/hugocardin/campy/pull/4) (`935c089`) |
| ✅ **A0.15: Lazy admin_server client** | + `import "server-only"` — landed [#9](https://github.com/hugocardin/campy/pull/9) |

Also tracked as GitHub issue [#2](https://github.com/hugocardin/campy/issues/2). (CI notes from [PR comment](https://github.com/hugocardin/campy/pull/1#issuecomment-6402363932).)

---

## Phase A — Demo discoverability (✅ done — merged [#17](https://github.com/hugocardin/campy/pull/17))

**Goal:** Guest can search → open a real campground → see sites. Demo-able without payments. Start after A0.

| Work | Detail |
| --- | --- |
| ✅ **A1: Campground detail page** | `/campgrounds/[id]` + site list — landed [#17](https://github.com/hugocardin/campy/pull/17) |
| ✅ **A2: Search/sort/filter wired** | Real queries; drop fake “124” — landed [#17](https://github.com/hugocardin/campy/pull/17) |
| ✅ **A3: Leaflet + OSM map** | Pins from lat/lng — landed [#17](https://github.com/hugocardin/campy/pull/17) |
| ✅ **A4: Honest result cards** | Real location; no fake ratings — landed [#17](https://github.com/hugocardin/campy/pull/17) |
| ✅ **A5: Near-me radius search** | PostGIS radius presets — landed [#18](https://github.com/hugocardin/campy/pull/18) |

**#24 leftovers (after D8):** ✅ effective nightly price [#95](https://github.com/hugocardin/campy/pull/95); ✅ **A23** guest-count [#97](https://github.com/hugocardin/campy/pull/97); ✅ **A24** admin pricing_rules validation [#98](https://github.com/hugocardin/campy/pull/98) ([#96](https://github.com/hugocardin/campy/issues/96)); ✅ [#93](https://github.com/hugocardin/campy/issues/93) email retry [#99](https://github.com/hugocardin/campy/pull/99); ✅ **D9** Resend (verified). [#24](https://github.com/hugocardin/campy/issues/24) closed. ✅ **A25** guest capacity [#101](https://github.com/hugocardin/campy/pull/101). ✅ **L2** reviews [#102](https://github.com/hugocardin/campy/pull/102). ✅ **B6** bookmarks [#100](https://github.com/hugocardin/campy/pull/100). ✅ **A26** sort-by-rating [#104](https://github.com/hugocardin/campy/pull/104). ✅ **L2.3** review flags + hide [#115](https://github.com/hugocardin/campy/pull/115). ✅ **L2.4** admin flagged-reviews queue [#117](https://github.com/hugocardin/campy/pull/117) / ✅ **L2.5** owner public reply [#118](https://github.com/hugocardin/campy/pull/118) ([#103](https://github.com/hugocardin/campy/issues/103) closed after [#136](https://github.com/hugocardin/campy/pull/136)). Parallel independent leftovers; dependent items start when prior PR is CI green + comments resolved.

**Parked from [#17](https://github.com/hugocardin/campy/pull/17) review (post-merge follow-up):**

| Work | Detail |
| --- | --- |
| ✅ **A6: Province normalize** | Quebec / Québec / QC labels — landed [#23](https://github.com/hugocardin/campy/pull/23) |
| ✅ **A7: Hookup filters** | Electricity / water / sewer — landed [#25](https://github.com/hugocardin/campy/pull/25) |
| ✅ **A8: Map on zero results** | Overlay instead of hiding map — landed [#28](https://github.com/hugocardin/campy/pull/28) ([#22](https://github.com/hugocardin/campy/issues/22)) |
| ✅ **A9: Amp-tier electricity** | 15/20/30/50; drop legacy 20A remap — [#29](https://github.com/hugocardin/campy/pull/29) / [#36](https://github.com/hugocardin/campy/pull/36) / [#70](https://github.com/hugocardin/campy/pull/70) / [#77](https://github.com/hugocardin/campy/pull/77) |
| ✅ **A10: Full hookup filter** | Water + sewer + any electricity — landed [#75](https://github.com/hugocardin/campy/pull/75) |
| ✅ **A11: Dump / driveway / rig filters** | Dump, pull-through/back-in, max rig — landed [#31](https://github.com/hugocardin/campy/pull/31) ([#27](https://github.com/hugocardin/campy/issues/27)) |
| ✅ **A12: Rig length metres** | Store feet; ft/m toggle — landed [#33](https://github.com/hugocardin/campy/pull/33) ([#32](https://github.com/hugocardin/campy/issues/32)) |
| ✅ **A13: Shared formatRigLength** | Metres on site cards — landed [#35](https://github.com/hugocardin/campy/pull/35) ([#34](https://github.com/hugocardin/campy/issues/34)) |
| ✅ **A14: Search v2 place + text** | Photon suggest, unaccent/trigram — landed [#38](https://github.com/hugocardin/campy/pull/38) ([#24](https://github.com/hugocardin/campy/issues/24)) |
| ✅ **A15: Search v2 scale leftovers** | Indexes, limiter, Search this area, a11y — landed [#39](https://github.com/hugocardin/campy/pull/39) |
| ✅ **A16: Site type + price filter/sort** | Landed [#40](https://github.com/hugocardin/campy/pull/40) |
| ✅ **A17: Amenities filter** | Park-level AND, URL `amenities=` — landed [#47](https://github.com/hugocardin/campy/pull/47) |
| ✅ **A18: Distance + price sort** | Near RPC `sort_key` — landed [#48](https://github.com/hugocardin/campy/pull/48) (rating sort → ✅ **A26** [#104](https://github.com/hugocardin/campy/pull/104)) |
| ✅ **A19: List↔map hover sync** | Card ↔ pin — landed [#50](https://github.com/hugocardin/campy/pull/50) |
| ✅ **A20: Multi-currency guest prices** | No FX; scope maxPrice by currency — landed [#51](https://github.com/hugocardin/campy/pull/51) |
| ✅ **A21: Lock park currency** | After sites or bookings exist — landed [#52](https://github.com/hugocardin/campy/pull/52) |
| ✅ **A22: Effective nightly price** | When stay dates set: maxPrice / price sort / “From $X/night” use avg of `pricing_rules` (weekend/season); without dates keep base. Shared TS+SQL with booking — landed [#95](https://github.com/hugocardin/campy/pull/95) ([#24](https://github.com/hugocardin/campy/issues/24) from [#40](https://github.com/hugocardin/campy/pull/40)) |
| ✅ **A23: Guest-count filter** | [#24](https://github.com/hugocardin/campy/issues/24) §2 — optional URL `guests` (1–20) + wire `pricing_rules` per-person into shared TS/SQL pricing. Omitted guests → ignore per-person. No capacity filter — [#97](https://github.com/hugocardin/campy/pull/97). |
| ✅ **A24: Admin pricing_rules validation** | [#96](https://github.com/hugocardin/campy/issues/96) — validate recognized keys with same parsers as `site-effective-price` on admin save; FR/EN errors for bad shape / out-of-bounds amounts; warn on unknown top-level keys — landed [#98](https://github.com/hugocardin/campy/pull/98). [#24](https://github.com/hugocardin/campy/issues/24) already closed. |
| ✅ **A25: Guest capacity filter** | `sites.max_guests` + search capacity filter when URL `guests` set + `create_booking` over_capacity — landed [#101](https://github.com/hugocardin/campy/pull/101); leave #24 closed. |
| ✅ **A26: Sort by rating** | Search `sort=rating` via `v_campground_review_stats` (nulls last) — landed [#104](https://github.com/hugocardin/campy/pull/104) (stacked on L2 [#102](https://github.com/hugocardin/campy/pull/102)). ✅ search RPC sort-key smoke harness — landed [#110](https://github.com/hugocardin/campy/pull/110); ✅ live `search_smoke` ops docs — landed [#116](https://github.com/hugocardin/campy/pull/116); local PostGIS fixture as default CI gate (no live secret; watermark + apply newer migrations) — [#128](https://github.com/hugocardin/campy/pull/128) (see `supabase/probes/search-rpc-sort-smoke-107.md`). Leave [#107](https://github.com/hugocardin/campy/issues/107) open until Hugo sets Actions secret `SEARCH_RPC_SMOKE_DATABASE_URL` and confirms one green live smoke. |

**#103 leftovers (after L2):** ✅ **L2.3** flags + hide [#115](https://github.com/hugocardin/campy/pull/115). ✅ **L2.4** admin flagged-reviews queue [#117](https://github.com/hugocardin/campy/pull/117). ✅ **L2.5** owner public review reply [#118](https://github.com/hugocardin/campy/pull/118). ✅ **role-at-hide column** [#123](https://github.com/hugocardin/campy/pull/123). ✅ **strict hide role checks** [#124](https://github.com/hugocardin/campy/pull/124) (require role on every hide + unhide auth via `hidden_by_role` / demoted-admin; from #123 leftovers). ✅ **owner-reply JWT probes** [#125](https://github.com/hugocardin/campy/pull/125). ✅ **L2.4a: Owner re-hide after elevated unhide** (Hugo rule: `elevated_unhide_at` gates owner hide until guest edit; DETAIL `cannot_hide_elevated_unhide`; dismiss also stamps; elevated hide clears; permanent/no TTL) — [#126](https://github.com/hugocardin/campy/pull/126). ✅ **owner UI `can_hide` pre-signal** [#127](https://github.com/hugocardin/campy/pull/127). ✅ **moderation caps + shared `_campy_owner_hide_blocked`** (single `campground_reviews_moderation_caps` RPC; can_hide / set_hidden share helper — from #127 leftovers) — landed [#136](https://github.com/hugocardin/campy/pull/136). [#103](https://github.com/hugocardin/campy/issues/103) closed after [#136](https://github.com/hugocardin/campy/pull/136). Owner hide kept; L2.4 auto-opens an owner audit flag on the support queue when a park owner hides; dismissed flags reopen on re-report (`a8919c4`). Guest-flags-behind-hide / owner-upsert-history / reopen-on-unhide / role-at-hide already shipped in #119–#123.

---

## Phase B — Guest profile polish

| Work | Detail |
| --- | --- |
| ✅ **B1: Editable profile** | Name + `profiles.default_rig_length` — landed [#41](https://github.com/hugocardin/campy/pull/41) |
| ✅ **B2: Shared RigLengthInput** | + `common.units` — landed [#43](https://github.com/hugocardin/campy/pull/43) |
| ✅ **B3: Preferred rig unit** | Persist ft/m — landed [#44](https://github.com/hugocardin/campy/pull/44) |
| ✅ **B4: Search pre-fill from profile** | Default rig into search — landed [#46](https://github.com/hugocardin/campy/pull/46) |
| ✅ **B5: My bookings stub** | Empty state UI — landed [#54](https://github.com/hugocardin/campy/pull/54) |
| ✅ **B6: Bookmarks / notification prefs** | Join table + guest bookmark UI + basic notification prefs — landed [#100](https://github.com/hugocardin/campy/pull/100) |

OAuth (Google/Facebook) and CAPTCHA: after email auth is stable.

---

## Phase C — Content completeness (admin / data) (✅ done)

| Work | Detail |
| --- | --- |
| ✅ **C1: Storage + site photos** | Bucket + upload; campground cover — landed [#56](https://github.com/hugocardin/campy/pull/56) |
| ✅ **C2: Cover in search RPCs** | Drop `enrichCampgroundCovers` — landed [#58](https://github.com/hugocardin/campy/pull/58) |
| ✅ **C3: Orphan media cleanup** | Delete-by-prefix + admin sweep + cron — [#60](https://github.com/hugocardin/campy/pull/60) / [#69](https://github.com/hugocardin/campy/pull/69) |
| ✅ **C4: SQL orphan listing RPC** | `storage.objects` anti-join — landed [#65](https://github.com/hugocardin/campy/pull/65) |
| ✅ **C5: Commission admin UI** | Edit fields on campgrounds — landed [#59](https://github.com/hugocardin/campy/pull/59) |
| ✅ **C6: Commission DB guards** | NOT NULL + CHECKs — landed [#62](https://github.com/hugocardin/campy/pull/62) ([#61](https://github.com/hugocardin/campy/issues/61)) |
| ✅ **C7: Pricing rules UI** | Optional JSON UI — landed [#64](https://github.com/hugocardin/campy/pull/64) |
| ✅ **C8: Site types admin + attrs** | Admin UI + attributes — [#66](https://github.com/hugocardin/campy/pull/66) / [#68](https://github.com/hugocardin/campy/pull/68) / [#78](https://github.com/hugocardin/campy/pull/78) |
| ✅ **C9: Commission/booking status seeds** | Landed [#63](https://github.com/hugocardin/campy/pull/63) |

Owner self-serve dashboard still later (Phase E); platform admin remains the content path.

---

## Phase D — Availability + booking (no Stripe yet)

Do **one branch/PR each**, in this order (dependencies top → bottom). Skip nothing above the next open row.

| Work | Detail |
| --- | --- |
| ✅ **D1: Bookings RLS** | Own-row SELECT; revoke anon; FK/NOT NULL on `user_id` — [#55](https://github.com/hugocardin/campy/issues/55) landed [#79](https://github.com/hugocardin/campy/pull/79) |
| ✅ **D2: Overlap + anonymize** | `EXCLUDE` + profile soft-delete path — [#80](https://github.com/hugocardin/campy/issues/80) landed [#81](https://github.com/hugocardin/campy/pull/81) |
| ✅ **D3: Hold TTL + sign-out** | Pending hold sweeper, EXCLUDE pre-check, `DB_ACCOUNT_DELETED` sign-out — [#82](https://github.com/hugocardin/campy/issues/82) landed [#83](https://github.com/hugocardin/campy/pull/83) |
| ✅ **D4: Availability model** | Blocked dates / owner calendar — landed [#86](https://github.com/hugocardin/campy/pull/86) |
| ✅ **D5: Create-booking RPC** | Guest book UI + simulated pay; SECURITY DEFINER RPC; inline expired-hold release — landed [#87](https://github.com/hugocardin/campy/pull/87) (`CAMPY_SIMULATED_PAYMENTS=1` for stub) |
| ✅ **D6: Preserve criteria across auth** | Keep search filters and book dates through sign-in — [#88](https://github.com/hugocardin/campy/issues/88) landed [#89](https://github.com/hugocardin/campy/pull/89) |
| ✅ **D6.1: Sign-up emailRedirectTo** | Confirmation keeps sanitized `redirect` — landed [#91](https://github.com/hugocardin/campy/pull/91) |
| ✅ **D7: Booking confirmation emails** | Edge Function + Resend wiring — landed [#92](https://github.com/hugocardin/campy/pull/92). Confirm soft-fails if Resend missing. |
| ✅ **D8: Search by available dates** | Needs D4; live bookings + blocks ([#24](https://github.com/hugocardin/campy/issues/24) §2 dates) — merged [#94](https://github.com/hugocardin/campy/pull/94). Guest count → **A23**. |
| ✅ **D7.1 / #93: Retry unsent confirmation emails** | Sweeper cron for confirmed rows missing `confirmation_email_sent_at` (recency + attempt cap); soft without Resend — landed [#99](https://github.com/hugocardin/campy/pull/99) ([#93](https://github.com/hugocardin/campy/issues/93)) |
| ✅ **D9: Resend account + Edge secrets** | Resend account + `RESEND_API_KEY` on Edge Functions; smoke send OK (ProtonMail). |
| **D9.1: Resend verified domain + `RESEND_FROM`** | Parked until Hugo has a domain — [#106](https://github.com/hugocardin/campy/issues/106). Sandbox From only delivers to the Resend account owner; other guests need a verified domain + Edge `RESEND_FROM` (e.g. `Campy <bookings@yourdomain.com>`). |

**Parked until Phase F (Stripe):** [#84](https://github.com/hugocardin/campy/issues/84) Stripe Checkout `expires_at` ↔ hold TTL + webhook confirm/refund + cancel reason. Do **not** start that half of #84 in D. Inline expired-hold release half of #84 is in D5.

**Next:** Phase E E1–E3 landed. [#143](https://github.com/hugocardin/campy/issues/143) follow-ups are done ([#148](https://github.com/hugocardin/campy/pull/148) merged). Hold Phase F until Hugo is happy with UX mockups (search mockup first, then app-wide look). #106 domain and #107 live search smoke still need you. **S1: Seasonal camping** stays parked; do not start that work.

Use existing `bookings` + `booking_statuses`; don’t create `reservations`.

---

## Phase E — Owner / admin tools

Hugo started Phase E (2026-12-09). ✅ **E1** [#140](https://github.com/hugocardin/campy/pull/140); ✅ **E2** [#141](https://github.com/hugocardin/campy/pull/141); ✅ **E3: Occupancy analytics stub** [#142](https://github.com/hugocardin/campy/pull/142). Follow-ups [#143](https://github.com/hugocardin/campy/issues/143) closed after ✅ occupancy RPC smoke [#148](https://github.com/hugocardin/campy/pull/148).

**Invariant (always):**

1. Roles: **user** (guest), **owner**, **admin**, **platform_admin**.
2. Park ops feature parity: **owner** and **admin** share the same campground/site/availability tools. Scope differs only — **owner** = parks they own; **admin** = any park (customer support).
3. **platform_admin** is the “do everything” role (platform owner): lookup CRUD (site types, amenities, amenity categories, …), user/role management, plus park ops. Prefer not collapsing this into “admin”.
4. Prefer one shared park-management UI/actions path with a scope check (own vs all), not separate owner vs admin feature sets. Keep platform-only screens behind `platform_admin`.

| Work | Detail |
| --- | --- |
| ✅ **E1: Owner / admin dashboard** | Shared management UI; owner RLS-scoped to owned parks; admin can open any park. **Hugo (2026-12-09):** platform_admin-only for create/delete, commission, activate/inactivate; owner+admin share park content only — landed [#140](https://github.com/hugocardin/campy/pull/140) |
| ✅ **E2: Bulk availability / calendar** | Same tools; owner = own parks; admin = any — landed [#141](https://github.com/hugocardin/campy/pull/141) |
| ✅ **E3: Occupancy analytics stub** | Landed [#142](https://github.com/hugocardin/campy/pull/142). Follow-ups [#143](https://github.com/hugocardin/campy/issues/143): ✅ park TZ [#145](https://github.com/hugocardin/campy/pull/145); ✅ park-ops locale Links [#144](https://github.com/hugocardin/campy/pull/144); ✅ capacity + per-night revenue [#146](https://github.com/hugocardin/campy/pull/146); ✅ locale outside park-ops + lint [#147](https://github.com/hugocardin/campy/pull/147); ✅ booking-time price snapshot [#149](https://github.com/hugocardin/campy/pull/149); ✅ occupancy RPC smoke [#148](https://github.com/hugocardin/campy/pull/148). [#143](https://github.com/hugocardin/campy/issues/143) closed. |

---

## Phase F — Payments (after D is solid)

Hold Phase F until Hugo is happy with UX mockups (search mockup first, then app-wide look). Before or while designing F, sketch **S1: Seasonal camping** so payments are not locked to one nightly checkout and one payment.

| Work | Detail |
| --- | --- |
| **F1: Stripe Checkout / PaymentIntent** | Fill `stripe_payment_intent_id` / `stripe_charge_id` |
| **F2: Hold TTL ↔ Stripe expiry** | [#84](https://github.com/hugocardin/campy/issues/84) Stripe half: `expires_at` ≤ `hold_expires_at`; webhook confirm/refund; cancel reason |
| **F3: Connect + commission fee** | Owner onboarding; `application_fee` from commission fields |
| **F4: Refunds / cancellation** | Cancellation/refunds policy |
| **F5: Stripe Tax** | When currency/tax rules are clear |

---

## Explicitly later (nice-to-have / post-MVP)

| Work | Detail |
| --- | --- |
| **L1: Spanish locale** | + DB-managed translations UI |
| ✅ **L2: Reviews / ratings** | Schema + guest write/read + park average — landed [#102](https://github.com/hugocardin/campy/pull/102); ✅ **A26** sort-by-rating — landed [#104](https://github.com/hugocardin/campy/pull/104); ✅ search card avg/count — landed [#108](https://github.com/hugocardin/campy/pull/108); ✅ guest edit / `edited_at` — landed [#111](https://github.com/hugocardin/campy/pull/111) |
| ✅ **L2.1: Edit review option stay labels** | Disambiguate edit select when same rating/same day — join stay site/dates into `my_campground_reviews` (no `booking_id`) — landed [#113](https://github.com/hugocardin/campy/pull/113) |
| ✅ **L2.2: Review list pagination** | Public list keyset `(created_at, id)` + See more via `list_public_campground_reviews` — landed [#114](https://github.com/hugocardin/campy/pull/114) |
| ✅ **L2.3: Review flags + hide** | Schema + guest flag + owner/admin/platform_admin hide — landed [#115](https://github.com/hugocardin/campy/pull/115). **Role note:** `admin` is global (any park), same as park-ops support. |
| ✅ **L2.4: Admin flagged-reviews queue** | Support admin (`admin` \| `platform_admin`) UI: open flags grouped by review; hide / unhide / dismiss — [#117](https://github.com/hugocardin/campy/pull/117). Owner hide kept; auto-opens owner audit flag on queue; dismissed flags reopen on re-report. ✅ role-at-hide [#123](https://github.com/hugocardin/campy/pull/123); ✅ strict hide role checks [#124](https://github.com/hugocardin/campy/pull/124); ✅ owner-reply JWT probes [#125](https://github.com/hugocardin/campy/pull/125). ✅ **L2.4a: Owner re-hide after elevated unhide** — Hugo rule (`elevated_unhide_at`; DETAIL `cannot_hide_elevated_unhide`; dismiss stamps; elevated hide clears; permanent/no TTL) — [#126](https://github.com/hugocardin/campy/pull/126). ✅ **owner `can_hide` UI pre-signal** [#127](https://github.com/hugocardin/campy/pull/127). ✅ **moderation caps + shared owner-hide-blocked** — landed [#136](https://github.com/hugocardin/campy/pull/136). [#103](https://github.com/hugocardin/campy/issues/103) closed after [#136](https://github.com/hugocardin/campy/pull/136). |
| ✅ **L2.5: Owner public review reply** | One public `owner_reply` + `owner_replied_at` (+ `owner_replied_by` audit, no public grant) per review; **park owner only** write for V1 (admin/platform_admin reply-as-park deferred); guest-visible on campground detail (en-CA / fr-CA). Notify author on reply deferred. |
| **L3: Messaging** | Guest ↔ owner |
| **L4: Crypto payments** | Post-MVP |
| **S1: Seasonal camping** | Parked design note. Do not start this work. See the note below. |

**S1: Seasonal camping** (parked; do not start). Hugo (2026-12-18): think about seasonal camping. Structure is undecided. End goal: the campground owner handles seasonal stays in the same Campy app (not a separate tool). Open questions left unresolved: seasonal site vs nightly booking, season dates, returning seasonal guests, availability vs nightly bookings, owner UI. Timing recommendation (coordinator, pending Hugo): do **not** build seasonal camping before F. Before or while designing F, sketch the model so Phase F payments are not locked to “one nightly checkout, one payment.” Build owner seasonal tools and installment payments **after** F, because smaller payments on specific dates need Stripe (subscriptions/invoices or scheduled charges), which F introduces. Do not start this work. Hold Phase F until Hugo is happy with UX mockups still applies.

---

## Suggested MVP sequence (practical)

1. ✅ **A0** — A0.1–A0.15 (merged [#1](https://github.com/hugocardin/campy/pull/1) + follow-ups)
2. ✅ **A** — A1–A21 (core [#17](https://github.com/hugocardin/campy/pull/17); search follow-ups through [#52](https://github.com/hugocardin/campy/pull/52)); A22–A23 search leftovers after D8
3. ✅ **B** — B1–B6 done (B6 [#100](https://github.com/hugocardin/campy/pull/100))
4. ✅ **C** — C1–C9 done
5. **D** — ✅ D1–D8 → ✅ A22 [#95](https://github.com/hugocardin/campy/pull/95) → ✅ A23 [#97](https://github.com/hugocardin/campy/pull/97) → ✅ A24 / #96 [#98](https://github.com/hugocardin/campy/pull/98) → ✅ #93 [#99](https://github.com/hugocardin/campy/pull/99) → ✅ D9 Resend
6. **E** — ✅ E1 [#140](https://github.com/hugocardin/campy/pull/140); ✅ E2 [#141](https://github.com/hugocardin/campy/pull/141); ✅ E3 [#142](https://github.com/hugocardin/campy/pull/142); ✅ [#143](https://github.com/hugocardin/campy/issues/143) follow-ups through [#148](https://github.com/hugocardin/campy/pull/148)
7. **F** — F1–F5 Stripe (hold until Hugo is happy with UX mockups). Sketch **S1** while designing F; build seasonal owner tools after F.

Admin-first catalog first, then discoverability before payments — same MVP intent as the old plan, with A0 explicit so guest work isn’t blocked by fragile admin or empty active parks.
