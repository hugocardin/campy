export type GuestAssistantLiveStatus = "live" | "deleted" | "error" | "missing";

export type GuestAssistantSessionGate =
  | { ok: true }
  | {
      ok: false;
      status: 403;
      code: "unauthenticated" | "forbidden";
    };

/**
 * Signed-in live guests only. Anonymous chat is out of scope for #90.
 * Deleted or unread profiles fail closed.
 */
export function guestAssistantSessionGate(input: {
  userId: string | null;
  profileLive: GuestAssistantLiveStatus;
}): GuestAssistantSessionGate {
  if (!input.userId) {
    return { ok: false, status: 403, code: "unauthenticated" };
  }
  if (input.profileLive !== "live") {
    return { ok: false, status: 403, code: "forbidden" };
  }
  return { ok: true };
}
