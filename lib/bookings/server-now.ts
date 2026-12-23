import "server-only";

/** Current server clock, used to correct the guest hold countdown. */
export function readServerNowMs(): number {
  return Date.now();
}
