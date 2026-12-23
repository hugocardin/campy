import { routes } from "@/lib/routes";

/**
 * Guest chrome shows the site footer. Park-ops and platform-admin shells
 * keep their own layout and omit it (#197).
 */
export function showsGuestSiteFooter(pathnameWithoutLocale: string): boolean {
  const adminRoot = routes.platformAdmin.root();
  return (
    pathnameWithoutLocale !== adminRoot &&
    !pathnameWithoutLocale.startsWith(`${adminRoot}/`)
  );
}
