"use client";

import { usePathname } from "@/i18n/navigation";
import { useEffect, useRef } from "react";

/**
 * Next.js resets window scroll on App Router navigations, not an inner
 * overflow container. `main#app-main` is that container for pages that do
 * not manage their own scroll (home/search and park detail still do).
 *
 * Skip the first mount so reload / scroll restoration stay intact, and
 * skip when the URL has a hash so `#anchor` targets are not snapped to top.
 */
export default function MainScrollReset() {
  const pathname = usePathname();
  const previousPathname = useRef(pathname);

  useEffect(() => {
    if (previousPathname.current === pathname) {
      return;
    }
    previousPathname.current = pathname;
    if (window.location.hash) {
      return;
    }
    document.getElementById("app-main")?.scrollTo(0, 0);
  }, [pathname]);

  return null;
}
