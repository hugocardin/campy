import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CANCELLATION_POLICY_SECTION_IDS,
  LEGAL_DOCUMENT_IDS,
  cancellationPolicyHref,
} from "./legal-documents";
import { routes } from "./routes";

describe("cancellation policy checkout links", () => {
  it("exposes a stable document id and section hashes for F4 / checkout", () => {
    assert.equal(LEGAL_DOCUMENT_IDS.cancellationPolicy, "cancellation-policy");
    assert.equal(cancellationPolicyHref(), routes.cancellationPolicy());
    assert.equal(
      cancellationPolicyHref("refunds"),
      `${routes.cancellationPolicy()}#${CANCELLATION_POLICY_SECTION_IDS.refunds}`,
    );
    assert.equal(
      cancellationPolicyHref("overview"),
      "/cancellation-policy#cancellation-policy-overview",
    );
  });
});
