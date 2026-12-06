#!/usr/bin/env python3
"""PostgREST JWT probes for campground_reviews owner-reply trigger branches (#103 / #118).

See supabase/probes/campground-reviews-rls.md §7k.

Exercises paths MCP/SQL Editor cannot: session_user=postgres is always a trusted
writer, so SET LOCAL ROLE authenticated still skips freeze / edited_at / soft-delete
author-edit U0001 in campground_reviews_before_write.

Requires env:
  NEXT_PUBLIC_SUPABASE_URL
  NEXT_PUBLIC_SUPABASE_ANON_KEY
  SUPABASE_SERVICE_ROLE_KEY
  DATABASE_URL   # fixture insert only (DISABLE TRIGGER USER → insert → ENABLE)

Optional:
  PROBE_CAMPGROUND_ID / PROBE_SITE_ID
  PROBE_TEMP_GRANT_OWNER_REPLY=1  # local/disposable DB only — temp UPDATE grant
                                  # for trigger-freeze; always REVOKE in finally

Never use GRANT … ON ALL TABLES. Never leave temp grants on shared live.
"""

from __future__ import annotations

import json
import os
import sys
import uuid
import urllib.error
import urllib.request
from typing import Any

try:
    import psycopg
except ImportError as e:  # pragma: no cover
    raise SystemExit("psycopg required: pip install 'psycopg[binary]'") from e

URL = os.environ["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
ANON = os.environ["NEXT_PUBLIC_SUPABASE_ANON_KEY"]
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
DB_URL = os.environ.get("DATABASE_URL")
TEMP_GRANT = os.environ.get("PROBE_TEMP_GRANT_OWNER_REPLY", "").strip() in {
    "1",
    "true",
    "yes",
}

DEFAULT_CAMPGROUND = "940da7c2-6f2c-410a-9d6e-c569cdcbd165"
DEFAULT_SITE = "e9c80c2e-0ae2-467c-93fe-a33c56edfe3e"
CAMPGROUND_ID = os.environ.get("PROBE_CAMPGROUND_ID", DEFAULT_CAMPGROUND)
SITE_ID = os.environ.get("PROBE_SITE_ID", DEFAULT_SITE)
BOOKING_ID = "a1111111-1111-4111-8111-111111111111"
REVIEW_ID = "b1111111-1111-4111-8111-111111111111"


class ProbeError(RuntimeError):
    pass


def rest(
    method: str,
    path: str,
    *,
    key: str,
    body: Any | None = None,
    prefer: str | None = None,
    apikey: str | None = None,
) -> tuple[int, Any]:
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
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            parsed: Any = json.loads(raw)
        except json.JSONDecodeError:
            parsed = raw
        return e.code, parsed


def exec_sql(query: str) -> None:
    if not DB_URL:
        raise ProbeError("DATABASE_URL required for fixture SQL")
    with psycopg.connect(DB_URL) as conn:
        conn.execute(query)
        conn.commit()


def create_user(email: str, password: str) -> str:
    status, body = rest(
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
    if status >= 400 or not isinstance(body, dict):
        raise ProbeError(f"create user {email}: {status} {body}")
    return str(body["id"])


def delete_user(user_id: str) -> None:
    status, body = rest("DELETE", f"/auth/v1/admin/users/{user_id}", key=SERVICE)
    if status >= 400 and status != 404:
        print(f"warn: delete user {user_id}: {status} {body}", file=sys.stderr)


def sign_in(email: str, password: str) -> tuple[str, str]:
    status, body = rest(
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
    status, body = rest("GET", path, key=SERVICE)
    if status >= 400:
        raise ProbeError(f"GET {path}: {status} {body}")
    return body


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


def main() -> int:
    results: dict[str, str] = {}
    suffix = uuid.uuid4().hex[:8]
    password = f"Probe-{uuid.uuid4().hex}!"
    author_email = f"probe-author-{suffix}@example.com"
    owner_email = f"probe-owner-{suffix}@example.com"

    author_id: str | None = None
    owner_id: str | None = None
    author_jwt = ""
    owner_jwt = ""
    original_owner_id: str | None = None
    granted_owner_reply = False
    trigger_disabled = False
    fixtures_inserted = False
    soft_deleted = False

    print("== owner-reply JWT probe ==")
    print(f"campground={CAMPGROUND_ID} site={SITE_ID} temp_grant={TEMP_GRANT}")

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
        original_owner_id = parks[0]["owner_id"]
        status, body = rest(
            "PATCH",
            f"/rest/v1/campgrounds?id=eq.{CAMPGROUND_ID}",
            key=SERVICE,
            body={"owner_id": owner_id},
            prefer="return=minimal",
        )
        if status >= 400:
            raise ProbeError(f"reassign owner: {status} {body}")

        exec_sql(
            f"""
BEGIN;
ALTER TABLE public.bookings DISABLE TRIGGER USER;
ALTER TABLE public.campground_reviews DISABLE TRIGGER USER;
DELETE FROM public.campground_reviews WHERE id = '{REVIEW_ID}'::uuid;
DELETE FROM public.bookings WHERE id = '{BOOKING_ID}'::uuid;
INSERT INTO public.bookings (
  id, user_id, site_id, check_in, check_out, total_price, status_id, guest_count
) VALUES (
  '{BOOKING_ID}'::uuid, '{author_id}'::uuid, '{SITE_ID}'::uuid,
  '2024-06-01', '2024-06-04', 120, 2, 2
);
INSERT INTO public.campground_reviews (
  id, booking_id, user_id, campground_id, rating, body,
  author_display_name, booking_confirmed, created_at, updated_at,
  owner_reply, owner_replied_at, owner_replied_by, edited_at
) VALUES (
  '{REVIEW_ID}'::uuid, '{BOOKING_ID}'::uuid, '{author_id}'::uuid,
  '{CAMPGROUND_ID}'::uuid, 5, 'Nice stay', 'Alex', true, now(), now(),
  'Park says hi', now(), '{owner_id}'::uuid, NULL
);
ALTER TABLE public.bookings ENABLE TRIGGER USER;
ALTER TABLE public.campground_reviews ENABLE TRIGGER USER;
COMMIT;
"""
        )
        fixtures_inserted = True
        print("fixtures inserted (write trigger re-enabled)")

        # 7b grant denial — existing privileges only
        status, body = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"owner_reply": "should not stick"},
            prefer="return=representation",
        )
        results["7b_grant_denial"] = (
            "PASS" if is_42501(status, body) else f"FAIL status={status} body={body}"
        )
        print("7b_grant_denial", results["7b_grant_denial"])

        rows = service_get(
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}&select=owner_reply"
        )
        if not rows or rows[0]["owner_reply"] != "Park says hi":
            raise ProbeError(f"owner_reply changed after grant probe: {rows}")

        if TEMP_GRANT:
            exec_sql(
                "GRANT UPDATE (owner_reply, owner_replied_at) "
                "ON TABLE public.campground_reviews TO authenticated;"
            )
            granted_owner_reply = True
            status, body = rest(
                "PATCH",
                f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
                key=author_jwt,
                apikey=ANON,
                body={
                    "owner_reply": "should not stick",
                    "owner_replied_at": "2099-01-01T00:00:00Z",
                },
                prefer="return=representation",
            )
            rows = service_get(
                f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
                f"&select=owner_reply"
            )
            frozen = bool(rows) and rows[0]["owner_reply"] == "Park says hi"
            results["7b_trigger_freeze"] = (
                "PASS" if frozen else f"FAIL status={status} row={rows} body={body}"
            )
            print("7b_trigger_freeze", results["7b_trigger_freeze"])
            exec_sql(
                "REVOKE UPDATE (owner_reply, owner_replied_at) "
                "ON TABLE public.campground_reviews FROM authenticated;"
            )
            granted_owner_reply = False
        else:
            results["7b_trigger_freeze"] = "SKIPPED (set PROBE_TEMP_GRANT_OWNER_REPLY=1 on disposable DB)"
            print("7b_trigger_freeze", results["7b_trigger_freeze"])

        # 7h disabled
        exec_sql(
            "ALTER TABLE public.campground_reviews "
            "DISABLE TRIGGER trg_campground_reviews_before_write;"
        )
        trigger_disabled = True
        status, body = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"body": "Nice stay (no trigger)", "rating": 3},
            prefer="return=representation",
        )
        rows = service_get(
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
            f"&select=body,edited_at,owner_reply"
        )
        disabled_ok = (
            bool(rows)
            and rows[0]["body"] == "Nice stay (no trigger)"
            and rows[0]["edited_at"] is None
            and rows[0]["owner_reply"] == "Park says hi"
        )
        results["7h_trigger_disabled"] = (
            "PASS" if disabled_ok else f"FAIL status={status} row={rows} body={body}"
        )
        print("7h_trigger_disabled", results["7h_trigger_disabled"])
        exec_sql(
            "ALTER TABLE public.campground_reviews "
            "ENABLE TRIGGER trg_campground_reviews_before_write;"
        )
        trigger_disabled = False

        # 7h enabled
        status, body = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"body": "Nice stay (edited)", "rating": 4},
            prefer="return=representation",
        )
        rows = service_get(
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}"
            f"&select=body,rating,edited_at,owner_reply,owner_replied_at"
        )
        enabled_ok = (
            bool(rows)
            and rows[0]["body"] == "Nice stay (edited)"
            and rows[0]["rating"] == 4
            and rows[0]["edited_at"] is not None
            and rows[0]["owner_reply"] == "Park says hi"
            and rows[0]["edited_at"] > rows[0]["owner_replied_at"]
        )
        results["7h_edited_at"] = (
            "PASS" if enabled_ok else f"FAIL status={status} row={rows} body={body}"
        )
        print("7h_edited_at", results["7h_edited_at"])

        # Soft-deleted author edit
        exec_sql(
            f"UPDATE public.profiles SET deleted_at = now() "
            f"WHERE id = '{author_id}'::uuid;"
        )
        soft_deleted = True
        status, body = rest(
            "PATCH",
            f"/rest/v1/campground_reviews?id=eq.{REVIEW_ID}",
            key=author_jwt,
            apikey=ANON,
            body={"body": "should fail soft-deleted"},
            prefer="return=representation",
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

        status, body = rest(
            "POST",
            "/rest/v1/rpc/set_campground_review_owner_reply",
            key=owner_jwt,
            apikey=ANON,
            body={"p_review_id": REVIEW_ID, "p_reply": "Still ok"},
        )
        results["owner_reply_rpc_control"] = (
            "PASS" if status < 400 else f"FAIL status={status} body={body}"
        )
        print("owner_reply_rpc_control", results["owner_reply_rpc_control"])

    finally:
        try:
            cleanup: list[str] = []
            if granted_owner_reply:
                cleanup.append(
                    "REVOKE UPDATE (owner_reply, owner_replied_at) "
                    "ON TABLE public.campground_reviews FROM authenticated;"
                )
            if trigger_disabled:
                cleanup.append(
                    "ALTER TABLE public.campground_reviews "
                    "ENABLE TRIGGER trg_campground_reviews_before_write;"
                )
            if soft_deleted and author_id:
                cleanup.append(
                    f"UPDATE public.profiles SET deleted_at = NULL "
                    f"WHERE id = '{author_id}'::uuid;"
                )
            if fixtures_inserted:
                cleanup.append(
                    f"DELETE FROM public.campground_reviews "
                    f"WHERE id = '{REVIEW_ID}'::uuid;"
                    f"DELETE FROM public.bookings WHERE id = '{BOOKING_ID}'::uuid;"
                )
            if original_owner_id:
                cleanup.append(
                    f"UPDATE public.campgrounds "
                    f"SET owner_id = '{original_owner_id}'::uuid "
                    f"WHERE id = '{CAMPGROUND_ID}'::uuid;"
                )
            if cleanup and DB_URL:
                exec_sql("\n".join(cleanup))
                print("sql cleanup ok")
        except Exception as e:  # noqa: BLE001
            print(f"warn: sql cleanup: {e}", file=sys.stderr)

        if author_id:
            delete_user(author_id)
        if owner_id:
            delete_user(owner_id)
        print("auth cleanup ok")

    print("\n== summary ==")
    failed = False
    for key, value in results.items():
        print(f"{key}: {value}")
        if value.startswith("FAIL"):
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ProbeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        raise SystemExit(2)
