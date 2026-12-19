"use client";

import { usePathname } from "@/i18n/navigation";
import { useEffect } from "react";

/**
 * Next.js resets window scroll on App Router navigations, not an inner
 * overflow container. `main#app-main` is that container for pages that do
 * not manage their own scroll (home/search and park detail still do).
 */
export default function MainScrollReset() {
  const pathname = usePathname();

  useEffect(() => {
    document.getElementById("app-main")?.scrollTo(0, 0);
  }, [pathname]);

  return null;
}
