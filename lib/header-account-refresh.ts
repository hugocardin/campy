import { routes } from "@/lib/routes";

export type HeaderAccountCache = {
  userId: string;
  roleName: string | null;
  fullName: string | null;
};

/** True when navigation leaves `/profile/edit`, where `full_name` can change. */
export function leftProfileEditPath(
  previousPathname: string | undefined,
  pathname: string | undefined,
): boolean {
  return (
    previousPathname === routes.profileEdit() &&
    pathname !== undefined &&
    pathname !== routes.profileEdit()
  );
}

/**
 * On a failed profile fetch, keep a row already loaded for this user.
 * Only fall back to empty name/role when nothing has loaded yet.
 */
export function headerAccountCacheAfterFetchFailure(
  previous: HeaderAccountCache | null,
  userId: string,
): HeaderAccountCache {
  if (previous?.userId === userId) {
    return previous;
  }
  return { userId, roleName: null, fullName: null };
}
