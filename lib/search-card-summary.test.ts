import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chunkIds, summarizeSearchCards } from "./search-card-summary";

describe("summarizeSearchCards", () => {
  it("requires water, sewer, and amp on the same site for a full-hookup badge", () => {
    const summaries = summarizeSearchCards(
      ["park"],
      [
        {
          campgroundId: "park",
          maxRigLengthFt: 35,
          electricityAmps: [30],
          hasWater: true,
          hasSewer: false,
        },
        {
          campgroundId: "park",
          maxRigLengthFt: 20,
          electricityAmps: [],
          hasWater: false,
          hasSewer: true,
        },
      ],
      [],
    );
    assert.equal(summaries.get("park")?.hookupBadge, "electric");
  });

  it("prefers 50A full hookup over 30A when both exist", () => {
    const summaries = summarizeSearchCards(
      ["park"],
      [
        {
          campgroundId: "park",
          maxRigLengthFt: null,
          electricityAmps: [30],
          hasWater: true,
          hasSewer: true,
        },
        {
          campgroundId: "park",
          maxRigLengthFt: 40,
          electricityAmps: [50],
          hasWater: true,
          hasSewer: true,
        },
      ],
      [{ campgroundId: "park", code: "PLAYGROUND" }],
    );
    const summary = summaries.get("park");
    assert.equal(summary?.hookupBadge, "full50");
    assert.equal(summary?.maxRigLengthFt, 40);
    assert.deepEqual(summary?.specAmenityCodes, ["PLAYGROUND"]);
  });

  it("ranks dump and playground ahead of other park amenities and leaves room for a rig tag", () => {
    const summaries = summarizeSearchCards(
      ["park"],
      [
        {
          campgroundId: "park",
          maxRigLengthFt: 32,
          electricityAmps: [],
          hasWater: false,
          hasSewer: false,
        },
      ],
      [
        { campgroundId: "park", code: "WIFI" },
        { campgroundId: "park", code: "dump_station" },
        { campgroundId: "park", code: "PLAYGROUND" },
        { campgroundId: "park", code: "WATER" },
      ],
    );
    assert.deepEqual(summaries.get("park")?.specAmenityCodes, [
      "DUMP_STATION",
      "PLAYGROUND",
    ]);
  });

  it("omits badges and tags when the park has no matching rows", () => {
    const summaries = summarizeSearchCards(["empty"], [], []);
    assert.deepEqual(summaries.get("empty"), {
      hookupBadge: null,
      maxRigLengthFt: null,
      specAmenityCodes: [],
    });
  });
});

describe("chunkIds", () => {
  it("splits long id lists for PostgREST filters", () => {
    assert.deepEqual(chunkIds(["a", "b", "c"], 2), [["a", "b"], ["c"]]);
    assert.deepEqual(chunkIds([], 2), []);
  });
});
