#!/usr/bin/env python3
"""PostgREST JWT probes for campground_reviews owner-reply trigger branches (#103 / #118).

See supabase/probes/campground-reviews-rls.md §7k.

Exercises paths MCP/SQL Editor cannot: session_user=postgres is always a trusted
writer, so SET LOCAL ROLE authenticated still skips freeze / edited_at / soft-delete
author-edit U0001 in campground_reviews_before_write.

Requires env (fail before any Auth/DB mutation):
  NEXT_PUBLIC_SUPABASE_URL
  NEXT_PUBLIC_SUPABASE_ANON_KEY
  SUPABASE_SERVICE_ROLE_KEY
  DATABASE_URL
  PROBE_CAMPGROUND_ID
  PROBE_SITE_ID

Optional:
  PROBE_CHECK_IN / PROBE_CHECK_OUT   # YYYY-MM-DD; check_out > check_in and
                                     # check_out <= today (default 1990-01-01/04)
  PROBE_TEMP_GRANT_OWNER_REPLY=1     # temp UPDATE (owner_reply*) for freeze probe
  PROBE_ALLOW_DISABLE_TRIGGER=1      # 7h-disabled control (skips write trigger)
  PROBE_I_KNOW_THIS_IS_DISPOSABLE=1  # allow DDL flags against non-localhost hosts
                                     # (operator bypass — not proof the DB is disposable)

Never GRANT … ON ALL TABLES. Prefer local supabase / true disposable for any
DDL (temp grant / DISABLE TRIGGER). Shared/live DDL only with explicit owner
approval (not the default). Live fixture insert may use
session_replication_role=replica (skips user + FK triggers for that txn only —
not the same as leaving table triggers enabled for concurrent traffic); never
DISABLE TRIGGER USER on live. Freeze PASS requires owner_reply and
owner_replied_at unchanged vs pre-PATCH.

Author PATCH uses Prefer: return=minimal,count=exact (not representation).
authenticated lacks column SELECT on user_id / booking_id / owner_replied_by /
hidden_by_role / etc., so PostgREST RETURNING * under representation fails with
42501. Freeze / disabled-trigger steps require status 204 and Content-Range
total /1 so a zero-row RLS miss cannot PASS. Row checks use service_role GET
(bypasses grants/RLS).
"""

from __future__ import annotations

import json
import os
import sys
import uuid
import urllib.error
import urllib.request
from datetime import date, datetime
from typing import Any
from urllib.parse import urlparse

try:
    import psycopg
except ImportError as e:  # pragma: no cover
    raise SystemExit("psycopg required: pip install 'psycopg[binary]'") from e

BOOKING_ID = "a1111111-1111-4111-8111-111111111111"
REVIEW_ID = "b1111111-1111-4111-8111-111111111111"
# Far-past defaults: prefer free range over colliding with live stays.
DEFAULT_CHECK_IN = date(1990, 1, 1)
DEFAULT_CHECK_OUT = date(1990, 1, 4)

# Populated by require_env() before any Auth/DB mutation.
URL = ""
ANON = ""
SERVICE = ""
DB_URL = ""
CAMPGROUND_ID = ""
SITE_ID = ""
CHECK_IN = DEFAULT_CHECK_IN
CHECK_OUT = DEFAULT_CHECK_OUT
TEMP_GRANT = False
ALLOW_DISABLE_TRIGGER = False
DISPOSABLE_ACK = False

REVOKE_OWNER_REPLY_SQL = (
    "REVOKE UPDATE (owner_reply, owner_replied_at) "
    "ON TABLE public.campground_reviews FROM authenticated;"
)
ENABLE_WRITE_TRIGGER_SQL = (
    "ALTER TABLE public.campground_reviews "
    "ENABLE TRIGGER trg_campground_reviews_before_write;"
)


class MissingEnv(Exception):
    """Required environment variable missing (exit 2)."""

    def __init__(self, name: str) -> None:
        self.name = name
        super().__init__(name)


class ProbeConfigError(Exception):
    """Invalid probe config (exit 2) — fail before Auth/owner mutations."""


class ProbeError(RuntimeError):
    pass


def _parse_stay_date(raw: str, env_name: str) -> date:
    try:
        return date.fromisoformat(raw)
    except ValueError as e:
        raise ProbeConfigError(
            f"{env_name}={raw!r} is not a valid YYYY-MM-DD date"
        ) from e


def require_env() -> None:
    """Fail closed: all required env must exist before Auth users / owner_id changes."""
    global URL, ANON, SERVICE, DB_URL, CAMPGROUND_ID, SITE_ID, CHECK_IN, CHECK_OUT
    global TEMP_GRANT, ALLOW_DISABLE_TRIGGER, DISPOSABLE_ACK

    def need(key: str) -> str:
        try:
            return os.environ[key]
        except KeyError as e:
            raise MissingEnv(key) from e

    URL = need("NEXT_PUBLIC_SUPABASE_URL").rstrip("/")
    ANON = need("NEXT_PUBLIC_SUPABASE_ANON_KEY")
    SERVICE = need("SUPABASE_SERVICE_ROLE_KEY")
    DB_URL = need("DATABASE_URL")
    CAMPGROUND_ID = need("PROBE_CAMPGROUND_ID")
    SITE_ID = need("PROBE_SITE_ID")

    check_in_raw = os.environ.get("PROBE_CHECK_IN", "").strip()
    check_out_raw = os.environ.get("PROBE_CHECK_OUT", "").strip()
    CHECK_IN = (
        _parse_stay_date(check_in_raw, "PROBE_CHECK_IN")
        if check_in_raw
        else DEFAULT_CHECK_IN
    )
    CHECK_OUT = (
        _parse_stay_date(check_out_raw, "PROBE_CHECK_OUT")
        if check_out_raw
        else DEFAULT_CHECK_OUT
    )
    today = date.today()
    if not (CHECK_OUT > CHECK_IN):
        raise ProbeConfigError(
            f"PROBE_CHECK_OUT ({CHECK_OUT.isoformat()}) must be > "
            f"PROBE_CHECK_IN ({CHECK_IN.isoformat()})"
        )
    if CHECK_OUT > today:
        raise ProbeConfigError(
            f"PROBE_CHECK_OUT ({CHECK_OUT.isoformat()}) must be <= today "
            f"({today.isoformat()}) — fixture stay must be completed"
        )

    TEMP_GRANT = os.environ.get("PROBE_TEMP_GRANT_OWNER_REPLY", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    ALLOW_DISABLE_TRIGGER = os.environ.get(
        "PROBE_ALLOW_DISABLE_TRIGGER", ""
    ).strip().lower() in {"1", "true", "yes"}
    DISPOSABLE_ACK = os.environ.get(
        "PROBE_I_KNOW_THIS_IS_DISPOSABLE", ""
    ).strip().lower() in {"1", "true", "yes"}


def _host_is_local(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except Exception:  # noqa: BLE001
        return False
    return host in {"localhost", "127.0.0.1", "::1"}


def target_is_local() -> bool:
    return _host_is_local(URL) and _host_is_local(DB_URL)


def allow_destructive_ddl() -> bool:
    """Temp grant / DISABLE write trigger — local or explicit disposable ack only."""
    return target_is_local() or DISPOSABLE_ACK


def rest(
    method: str,
    path: str,
    *,
    key: str,
    body: Any | None = None,
    prefer: str | None = None,
    apikey: str | None = None,
) -> tuple[int, Any, dict[str, str]]:
    api = apikey if apikey is not None else key
    headers = {
        "apikey": api,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }
    if prefer:
        headers["Prefer"] = prefer
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(URL + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            raw = resp.read().decode()
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, (json.loads(raw) if raw else None), resp_headers
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            parsed: Any = json.loads(raw)
        except json.JSONDecodeError:
            parsed = raw
        resp_headers = {k.lower(): v for k, v in e.headers.items()} if e.headers else {}
        return e.code, parsed, resp_headers


def content_range_total(headers: dict[str, str]) -> int | None:
    """Parse PostgREST Content-Range total (e.g. */1 or 0-0/1 → 1)."""
    cr = headers.get("content-range")
    if not cr or "/" not in cr:
        return None
    total = cr.rsplit("/", 1)[-1].strip()
    if total == "*":
        return None
    try:
        return int(total)
    except ValueError:
        return None


def patch_ok_matched_one(status: int, headers: dict[str, str]) -> bool:
    """True when PATCH succeeded and Content-Range reports exactly one matched row."""
    return status in (200, 204) and content_range_total(headers) == 1


def exec_sql(query: str, params: dict[str, Any] | tuple[Any, ...] | None = None) -> None:
    with psycopg.connect(DB_URL) as conn:
        conn.execute(query, params)
        conn.commit()


def exec_sql_tx(statements: list[tuple[str, dict[str, Any] | None]]) -> None:
    """Run one or more statements in a single transaction (psycopg3 extended protocol).

    Bound params require one statement per execute — Postgres rejects multi-command
    prepared statements. SET LOCAL must share this transaction with later writes.
    """
    with psycopg.connect(DB_URL) as conn:
        with conn.transaction():
            for query, params in statements:
                conn.execute(query, params)


def create_user(email: str, password: str) -> str:
    status, body, _headers = rest(
        "POST",
        "/auth/v1/admin/users",
        key=SERVICE,
        body={
            "email": email,
            "password": password,
            "email_confirm": True,
            "user_metadata": {"full_name": "Probe JWT User"},
        },
    )
    if status >= 400 or not isinstance(body, dict) or "id" not in body:
        raise ProbeError(f"create user {email}: {status} {body}")
    return str(body["id"])


def delete_user(user_id: str) -> None:
    status, body, _headers = rest(
        "DELETE", f"/auth/v1/admin/users/{user_id}", key=SERVICE
    )
    if status >= 400 and status != 404:
        print(f"warn: delete user {user_id}: {status} {body}", file=sys.stderr)


def sign_in(email: str, password: str) -> tuple[str, str]:
    status, body, _headers = rest(
        "POST",
        "/auth/v1/token?grant_type=password",
        key=ANON,
        body={"email": email, "password": password},
        apikey=ANON,
    )
    if status >= 400 or not isinstance(body, dict):
        raise ProbeError(f"sign_in {email}: {status} {body}")
    token = body.get("access_token")
    uid = (body.get("user") or {}).get("id")
    if not token or not uid:
        raise ProbeError(f"sign_in missing token/user: {body}")
    return str(uid), str(token)


def service_get(path: str) -> Any:
    status, body, _headers = rest("GET", path, key=SERVICE)
    if status >= 400:
        raise ProbeError(f"GET {path}: {status} {body}")
    return body


def restore_owner_rest(campground_id: str, owner_id: str) -> bool:
    status, body, _headers = rest(
        "PATCH",
        f"/rest/v1/campgrounds?id=eq.{campground_id}",
        key=SERVICE,
        body={"owner_id": owner_id},
        prefer="return=minimal",
    )
    if status >= 400:
        print(f"warn: REST restore owner failed: {status} {body}", file=sys.stderr)
        return False
    return True


def assert_no_booking_overlap(
    site_id: str, check_in: date, check_out: date
) -> None:
    """Fail early if a pending/confirmed booking overlaps the fixture stay.

    Half-open [check_in, check_out) matches bookings_no_overlap.
    """
    cin = check_in.isoformat()
    cout = check_out.isoformat()
    # status_id 1=pending, 2=confirmed (seed ids used by bookings_no_overlap)
    path = (
        f"/rest/v1/bookings?site_id=eq.{site_id}"
        f"&status_id=in.(1,2)"
        f"&check_in=lt.{cout}"
        f"&check_out=gt.{cin}"
        f"&id=neq.{BOOKING_ID}"
        f"&select=id,check_in,check_out,status_id"
    )
    rows = service_get(path)
    if rows:
        raise ProbeError(
            f"PROBE_SITE_ID={site_id} has overlapping booking(s) for "
            f"[{cin}, {cout}): {rows}. "
            "Pick a free range via PROBE_CHECK_IN / PROBE_CHECK_OUT "
            "(defaults are far past: 1990-01-01 / 1990-01-04)."
        )


def is_42501(status: int, body: Any) -> bool:
    if status < 400:
        return False
    blob = json.dumps(body) if not isinstance(body, str) else body
    return "42501" in blob or "permission denied" in blob.lower()


def is_u0001(status: int, body: Any) -> bool:
    if status < 400:
        return False
    blob = json.dumps(body) if not isinstance(body, str) else body
    return "U0001" in blob


def parse_ts(value: str) -> datetime:
    # PostgREST returns e.g. 2026-12-06T05:00:00.123456+00:00
    return datetime.fromisoformat(value)


def main() -> int:
    require_env()
    results: dict[str, str] = {}
    recovery: list[str] = []
    suffix = uuid.uuid4().hex[:8]
    password = f"Probe-{uuid.uuid4().hex}!"
    author_email = f"probe-author-{suffix}@example.com"
    owner_email = f"probe-owner-{suffix}@example.com"

    author_id: str | None = None
    owner_id: str | None = None
    author_jwt = ""
    owner_jwt = ""
    original_owner_id: str | None = None
    owner_reassigned = False
    granted_owner_reply = False
    trigger_disabled = False
    fixtures_inserted = False
    soft_deleted = False
    owner_restored = False
    cleanup_failed = False

    local = target_is_local()
    print("== owner-reply JWT probe ==")
    print(
        f"campground={CAMPGROUND_ID} site={SITE_ID} "
        f"stay=[{CHECK_IN.isoformat()},{CHECK_OUT.isoformat()}) "
        f"local={local} disposable_ack={DISPOSABLE_ACK} "
        f"temp_grant={TEMP_GRANT} allow_disable_trigger={ALLOW_DISABLE_TRIGGER}"
    )

    try:
        author_id = create_user(author_email, password)
        owner_id = create_user(owner_email, password)
        author_id, author_jwt = sign_in(author_email, password)
        owner_id, owner_jwt = sign_in(owner_email, password)
        print(f"author={author_id}")
        print(f"owner={owner_id}")

        parks = service_get(
            f"/rest/v1/campgrounds?id=eq.{CAMPGROUND_ID}&select=id,owner_id"
        )
        if not parks:
            raise ProbeError(f"campground {CAMPGROUND_ID} not found")
        original_owner_id = parks[0].get("owner_id")
        if not original_owner_id:
            raise ProbeError(
                f"campground {CAMPGROUND_ID} has NULL owner_id — refuse reassignment "
                "(probe needs a real owner to restore). Pick a park with an owner."
            )

        assert_no_booking_overlap(SITE_ID, CHECK_IN, CHECK_OUT)

        status, body, _headers = rest(
            "PATCH",
            f"/rest/v1/campgrounds?id=eq.{CAMPGROUND_ID}",
            key=SERVICE,
            body={"owner_id": owner_id},
            prefer="return=minimal",
        )
        if status >= 400:
            raise ProbeError(f"reassign owner: {status} {body}")
        owner_reassigned = True

        # Fixture insert: session_replication_role=replica skips *user and FK*
        # triggers for this txn only (avoids ACCESS EXCLUSIVE DISABLE TRIGGER USER).
        # Exclusion/CHECK constraints still apply; overlap was checked above.
        # One statement per execute (psycopg3 extended protocol + SET LOCAL same txn).
        fixture_params: dict[str, Any] = {
            "review_id": REVIEW_ID,
            "booking_id": BOOKING_ID,
            "author_id": author_id,
            "owner_id": owner_id,
            "site_id": SITE_ID,
            "campground_id": CAMPGROUND_ID,
            "check_in": CHECK_IN,
            "check_out": CHECK_OUT,
        }
        exec_sql_tx(
            [
                ("SET LOCAL session_replication_role = replica", None),
                (
                    "DELETE FROM public.campground_reviews "
                    "WHERE id = %(review_id)s::uuid",
                    fixture_params,
                ),
                (
                    "DELETE FROM public.bookings WHERE id = %(booking_id)s::uuid",
                    fixture_params,
                ),
                (
                    """
INSERT INTO public.bookings (
  id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
) VALUES (
  %(booking_id)s::uuid, %(author_id)s::uuid, %(site_id)s::uuid,
  %(check_in)s, %(check_out)s, 120, 2, 2
)
""",
                    fixture_params,
                ),
                (
                    """
INSERT INTO public.campground_reviews (
  id, booking_id, user_id, campground_id, rating, body,
  author_display_name, booking_confirmed, created_at, updated_at,
  owner_reply, owner_replied_at, owner_replied_by, edited_at
) VALUES (
  %(review_id)s::uuid, %(booking_id)s::uuid, %(author_id)s::uuid,
  %(campground_id)s::uuid, 5, 'Nice stay', 'Alex', true, now(), now(),
  'Park says hi', now(), %(owner_id)s::uuid, NULL
)
""",
                    fixture_params,
                ),
            ]
        )
        fixtures_inserted = True
        print(
            "fixtures inserted "
            "(session_replication_role=replica: user+FK triggers skipped for "
            "fixture insert only)"
        )

        # 7b grant denial — existing privileges only
        status, body, _headers = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"owner_reply": "should not stick"},
            prefer="return=minimal",
        )
        results["7b_grant_denial"] = (
            "PASS" if is_42501(status, body) else f"FAIL status={status} body={body}"
        )
        print("7b_grant_denial", results["7b_grant_denial"])

        rows = service_get(
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
            f"&select=owner_reply,owner_replied_at"
        )
        if (
            not rows
            or rows[0]["owner_reply"] != "Park says hi"
            or rows[0]["owner_replied_at"] is None
        ):
            raise ProbeError(
                f"owner_reply* unexpected after grant probe: {rows}"
            )
        pre_freeze_reply = rows[0]["owner_reply"]
        pre_freeze_replied_at = rows[0]["owner_replied_at"]

        if TEMP_GRANT:
            if not allow_destructive_ddl():
                results["7b_trigger_freeze"] = (
                    "SKIPPED (PROBE_TEMP_GRANT_OWNER_REPLY requires localhost "
                    "or PROBE_I_KNOW_THIS_IS_DISPOSABLE=1)"
                )
                print("7b_trigger_freeze", results["7b_trigger_freeze"])
            else:
                print("recovery SQL if process dies after GRANT:")
                print(f"  {REVOKE_OWNER_REPLY_SQL}")
                exec_sql(
                    "GRANT UPDATE (owner_reply, owner_replied_at) "
                    "ON TABLE public.campground_reviews TO authenticated;"
                )
                granted_owner_reply = True
                status, body, headers = rest(
                    "PATCH",
                    f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
                    key=author_jwt,
                    apikey=ANON,
                    body={
                        "owner_reply": "should not stick",
                        "owner_replied_at": "2099-01-01T00:00:00Z",
                    },
                    prefer="return=minimal,count=exact",
                )
                rows = service_get(
                    f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
                    f"&select=owner_reply,owner_replied_at"
                )
                frozen = (
                    patch_ok_matched_one(status, headers)
                    and bool(rows)
                    and rows[0]["owner_reply"] == pre_freeze_reply
                    and rows[0]["owner_replied_at"] == pre_freeze_replied_at
                )
                results["7b_trigger_freeze"] = (
                    "PASS"
                    if frozen
                    else (
                        f"FAIL status={status} content_range="
                        f"{headers.get('content-range')!r} "
                        f"pre_reply={pre_freeze_reply!r} "
                        f"pre_replied_at={pre_freeze_replied_at!r} "
                        f"row={rows} body={body}"
                    )
                )
                print("7b_trigger_freeze", results["7b_trigger_freeze"])
                exec_sql(REVOKE_OWNER_REPLY_SQL)
                granted_owner_reply = False
        else:
            results["7b_trigger_freeze"] = (
                "SKIPPED (set PROBE_TEMP_GRANT_OWNER_REPLY=1 on local/disposable)"
            )
            print("7b_trigger_freeze", results["7b_trigger_freeze"])

        # 7h disabled — never on shared live
        if ALLOW_DISABLE_TRIGGER and allow_destructive_ddl():
            print("recovery SQL if process dies after DISABLE TRIGGER:")
            print(f"  {ENABLE_WRITE_TRIGGER_SQL}")
            exec_sql(
                "ALTER TABLE public.campground_reviews "
                "DISABLE TRIGGER trg_campground_reviews_before_write;"
            )
            trigger_disabled = True
            status, body, headers = rest(
                "PATCH",
                f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
                key=author_jwt,
                apikey=ANON,
                body={"body": "Nice stay (no trigger)", "rating": 3},
                prefer="return=minimal,count=exact",
            )
            rows = service_get(
                f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
                f"&select=body,edited_at,owner_reply"
            )
            disabled_ok = (
                patch_ok_matched_one(status, headers)
                and bool(rows)
                and rows[0]["body"] == "Nice stay (no trigger)"
                and rows[0]["edited_at"] is None
                and rows[0]["owner_reply"] == "Park says hi"
            )
            results["7h_trigger_disabled"] = (
                "PASS"
                if disabled_ok
                else (
                    f"FAIL status={status} content_range="
                    f"{headers.get('content-range')!r} row={rows} body={body}"
                )
            )
            print("7h_trigger_disabled", results["7h_trigger_disabled"])
            exec_sql(ENABLE_WRITE_TRIGGER_SQL)
            trigger_disabled = False
        else:
            results["7h_trigger_disabled"] = (
                "SKIPPED (local/disposable only; set PROBE_ALLOW_DISABLE_TRIGGER=1)"
            )
            print("7h_trigger_disabled", results["7h_trigger_disabled"])

        # 7h enabled
        status, body, headers = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"body": "Nice stay (edited)", "rating": 4},
            prefer="return=minimal,count=exact",
        )
        rows = service_get(
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
            f"&select=body,rating,edited_at,owner_reply,owner_replied_at"
        )
        enabled_ok = False
        if (
            patch_ok_matched_one(status, headers)
            and bool(rows)
            and rows[0]["body"] == "Nice stay (edited)"
            and rows[0]["rating"] == 4
            and rows[0]["edited_at"] is not None
            and rows[0]["owner_reply"] == "Park says hi"
            and rows[0]["owner_replied_at"] is not None
        ):
            enabled_ok = parse_ts(rows[0]["edited_at"]) > parse_ts(
                rows[0]["owner_replied_at"]
            )
        results["7h_edited_at"] = (
            "PASS"
            if enabled_ok
            else (
                f"FAIL status={status} content_range="
                f"{headers.get('content-range')!r} row={rows} body={body}"
            )
        )
        print("7h_edited_at", results["7h_edited_at"])

        # Soft-deleted author edit
        exec_sql(
            f"UPDATE public.profiles SET deleted_at = now() "
            f"WHERE id = '{author_id}'::uuid;"
        )
        soft_deleted = True
        status, body, _headers = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"body": "should fail soft-deleted"},
            prefer="return=minimal",
        )
        results["soft_deleted_author_edit"] = (
            "PASS" if is_u0001(status, body) else f"FAIL status={status} body={body}"
        )
        print("soft_deleted_author_edit", results["soft_deleted_author_edit"])
        exec_sql(
            f"UPDATE public.profiles SET deleted_at = NULL "
            f"WHERE id = '{author_id}'::uuid;"
        )
        soft_deleted = False

        status, body, _headers = rest(
            "POST",
            "/rest/v1/rpc/set_campground_review_owner_reply",
            key=owner_jwt,
            apikey=ANON,
            body={"p_review_id": REVIEW_ID, "p_reply": "Still ok"},
        )
        rows = service_get(
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
            f"&select=owner_reply,owner_replied_at"
        )
        rpc_ok = (
            status < 400
            and bool(rows)
            and rows[0]["owner_reply"] == "Still ok"
            and rows[0]["owner_replied_at"] is not None
        )
        results["owner_reply_rpc_control"] = (
            "PASS" if rpc_ok else f"FAIL status={status} row={rows} body={body}"
        )
        print("owner_reply_rpc_control", results["owner_reply_rpc_control"])

    finally:
        # Per-step cleanup (most critical first). Never one all-or-nothing txn.
        def step(label: str, fn: Any) -> bool:
            nonlocal cleanup_failed
            try:
                fn()
                print(f"cleanup ok: {label}")
                return True
            except Exception as e:  # noqa: BLE001
                cleanup_failed = True
                print(f"cleanup FAIL: {label}: {e}", file=sys.stderr)
                return False

        if trigger_disabled:
            recovery.append(ENABLE_WRITE_TRIGGER_SQL)
            step("ENABLE write trigger", lambda: exec_sql(ENABLE_WRITE_TRIGGER_SQL))
            trigger_disabled = False

        if granted_owner_reply:
            recovery.append(REVOKE_OWNER_REPLY_SQL)
            step("REVOKE owner_reply UPDATE", lambda: exec_sql(REVOKE_OWNER_REPLY_SQL))
            granted_owner_reply = False

        if soft_deleted and author_id:
            recovery.append(
                f"UPDATE public.profiles SET deleted_at = NULL "
                f"WHERE id = '{author_id}'::uuid;"
            )
            step(
                "clear author soft-delete",
                lambda: exec_sql(
                    f"UPDATE public.profiles SET deleted_at = NULL "
                    f"WHERE id = '{author_id}'::uuid;"
                ),
            )
            soft_deleted = False

        if fixtures_inserted:
            recovery.append(
                f"DELETE FROM public.campground_reviews WHERE id = '{REVIEW_ID}'::uuid; "
                f"DELETE FROM public.bookings WHERE id = '{BOOKING_ID}'::uuid;"
            )
            step(
                "delete fixtures",
                lambda: exec_sql(
                    f"DELETE FROM public.campground_reviews "
                    f"WHERE id = '{REVIEW_ID}'::uuid;"
                    f"DELETE FROM public.bookings WHERE id = '{BOOKING_ID}'::uuid;"
                ),
            )
            fixtures_inserted = False

        if owner_reassigned and original_owner_id:
            recovery.append(
                f"-- REST or SQL: restore campgrounds.owner_id = '{original_owner_id}' "
                f"WHERE id = '{CAMPGROUND_ID}'"
            )

            def _restore() -> None:
                nonlocal owner_restored
                # Prefer REST so restore works even if later SQL is broken.
                if restore_owner_rest(CAMPGROUND_ID, original_owner_id):
                    owner_restored = True
                    return
                exec_sql(
                    f"UPDATE public.campgrounds "
                    f"SET owner_id = '{original_owner_id}'::uuid "
                    f"WHERE id = '{CAMPGROUND_ID}'::uuid;"
                )
                owner_restored = True

            step("restore park owner", _restore)

        if author_id:
            delete_user(author_id)
        if owner_id:
            if owner_reassigned and not owner_restored:
                print(
                    "SKIP delete probe owner: park owner restore failed — "
                    f"keep Auth user {owner_id} until owner_id is restored",
                    file=sys.stderr,
                )
                recovery.append(
                    f"-- After restoring campgrounds.owner_id, delete Auth user {owner_id}"
                )
                cleanup_failed = True
            else:
                delete_user(owner_id)
        print("auth cleanup done")

        if cleanup_failed and recovery:
            print("\n== recovery SQL (run manually if needed) ==", file=sys.stderr)
            for line in recovery:
                print(line, file=sys.stderr)

    print("\n== summary ==")
    failed = cleanup_failed
    for key, value in results.items():
        print(f"{key}: {value}")
        if value.startswith("FAIL"):
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except MissingEnv as e:
        print(
            f"ERROR: missing required env {e.name}. "
            "Need NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, "
            "SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL, "
            "PROBE_CAMPGROUND_ID, PROBE_SITE_ID.",
            file=sys.stderr,
        )
        raise SystemExit(2) from e
    except ProbeConfigError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        raise SystemExit(2) from e
    except ProbeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        raise SystemExit(2)
