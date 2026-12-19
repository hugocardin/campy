import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  headerAccountCacheAfterFetchFailure,
  leftProfileEditPath,
} from "./header-account-refresh";

describe("leftProfileEditPath", () => {
  it("refreshes after leaving profile edit", () => {
    assert.equal(leftProfileEditPath("/profile/edit", "/profile"), true);
    assert.equal(leftProfileEditPath("/profile/edit", "/"), true);
  });

  it("does not refresh on other navigations or while staying on edit", () => {
    assert.equal(leftProfileEditPath("/profile/edit", "/profile/edit"), false);
    assert.equal(leftProfileEditPath("/profile", "/profile/edit"), false);
    assert.equal(leftProfileEditPath("/search", "/profile"), false);
    assert.equal(leftProfileEditPath(undefined, "/profile"), false);
  });
});

describe("headerAccountCacheAfterFetchFailure", () => {
  const loaded = {
    userId: "user-1",
    roleName: "owner",
    fullName: "Hugo Cardin",
  };

  it("keeps the loaded row for the same user", () => {
    assert.deepEqual(
      headerAccountCacheAfterFetchFailure(loaded, "user-1"),
      loaded,
    );
  });

  it("falls back to empty name and role when nothing loaded for this user", () => {
    assert.deepEqual(headerAccountCacheAfterFetchFailure(null, "user-1"), {
      userId: "user-1",
      roleName: null,
      fullName: null,
    });
    assert.deepEqual(
      headerAccountCacheAfterFetchFailure(loaded, "user-2"),
      {
        userId: "user-2",
        roleName: null,
        fullName: null,
      },
    );
  });
});
