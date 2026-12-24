import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectGuestAssistantCheckoutLinks } from "./checkout-links";

const HREF = "/campgrounds/a/sites/b/book?checkIn=2027-07-01&lastNight=2027-07-03";

describe("guest assistant checkout links", () => {
  it("upgrades a matching-site link after a pending hold on the same href", () => {
    const links = collectGuestAssistantCheckoutLinks([
      {
        parts: [
          {
            type: "tool-check_site_availability",
            output: {
              checkoutHref: HREF,
              available: true,
              site: { name: "A12" },
              checkIn: "2027-07-01",
              lastNight: "2027-07-03",
            },
          },
        ],
      },
      {
        parts: [
          {
            type: "tool-create_pending_hold",
            output: {
              checkoutHref: HREF,
              pending: true,
              siteName: "A12",
              checkIn: "2027-07-01",
              lastNight: "2027-07-03",
            },
          },
        ],
      },
    ]);
    assert.equal(links.length, 1);
    assert.equal(links[0]?.labelKey, "openCheckout");
    assert.equal(links[0]?.siteName, "A12");
    assert.equal(links[0]?.stayLabel, "2027-07-01 – 2027-07-03");
  });

  it("keeps separate links for different sites", () => {
    const other = "/campgrounds/a/sites/c/book";
    const links = collectGuestAssistantCheckoutLinks([
      {
        parts: [
          {
            type: "tool-quote_price",
            output: {
              checkoutHref: HREF,
              site: { name: "A12" },
            },
          },
          {
            type: "tool-quote_price",
            output: {
              checkoutHref: other,
              siteName: "B4",
              seasonName: "Summer",
            },
          },
        ],
      },
    ]);
    assert.deepEqual(
      links.map((link) => [link.siteName, link.stayLabel, link.labelKey]),
      [
        ["A12", null, "openMatchingSite"],
        ["B4", "Summer", "openMatchingSite"],
      ],
    );
  });
});
