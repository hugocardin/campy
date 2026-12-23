import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseBookingRpcRow } from "./rpc-row";

const baseRow = {
  id: "a1670002-0000-4000-8000-000000000041",
  user_id: "a1670002-0000-4000-8000-000000000003",
  site_id: "a1670002-0000-4000-8000-000000000021",
  check_in: "2030-06-01",
  check_out: "2030-06-03",
  nights: 2,
  total_price: 80,
  status_id: 1,
  status_name: "pending",
  hold_expires_at: "2030-06-01T00:30:00.000Z",
  pending_since: "2030-06-01T00:00:00.000Z",
  created_at: "2030-06-01T00:00:00.000Z",
  updated_at: "2030-06-01T00:00:00.000Z",
};

describe("parseBookingRpcRow", () => {
  it("accepts a create_booking hold row and a one-element array", () => {
    const parsed = parseBookingRpcRow(baseRow);
    assert.ok(parsed);
    assert.equal(parsed?.id, baseRow.id);
    assert.equal(parsed?.status_name, "pending");
    assert.equal(parsed?.hold_expires_at, baseRow.hold_expires_at);
    assert.equal(parsed?.nights, 2);

    const fromArray = parseBookingRpcRow([baseRow]);
    assert.equal(fromArray?.id, baseRow.id);
  });

  it("rejects missing ids, unknown status, and unknown outcome", () => {
    assert.equal(parseBookingRpcRow(null), undefined);
    assert.equal(parseBookingRpcRow({ ...baseRow, id: "not-a-uuid" }), undefined);
    assert.equal(
      parseBookingRpcRow({ ...baseRow, status_name: "completed" }),
      undefined,
    );
    assert.equal(
      parseBookingRpcRow({ ...baseRow, outcome: "refunded" }),
      undefined,
    );
    assert.equal(
      parseBookingRpcRow({ ...baseRow, hold_expires_at: "" }),
      undefined,
    );
  });

  it("keeps a hold_expired simulate outcome", () => {
    const parsed = parseBookingRpcRow({
      ...baseRow,
      status_name: "cancelled",
      hold_expires_at: null,
      pending_since: null,
      outcome: "hold_expired",
    });
    assert.equal(parsed?.outcome, "hold_expired");
    assert.equal(parsed?.hold_expires_at, null);
  });
});
