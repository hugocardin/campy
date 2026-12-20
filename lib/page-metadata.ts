import { bilingualAlternates } from "@/lib/locale-alternates";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";

export async function generatePageMetadata(
  namespace: string,
  titleKey = "meta.title",
  descriptionKey = "meta.description",
): Promise<Metadata> {
  const t = await getTranslations(namespace);
  const pathname = (await pathnameFromRequestHeaders()) ?? "/";
  return {
    title: t(titleKey),
    description: t(descriptionKey),
    alternates: await bilingualAlternates(pathname),
  };
}

async function pathnameFromRequestHeaders(): Promise<string | null> {
  const headerStore = await headers();
  const candidates = [
    headerStore.get("x-pathname"),
    headerStore.get("next-url"),
    headerStore.get("x-invoke-path"),
    headerStore.get("x-url"),
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const pathname = raw.startsWith("http")
        ? new URL(raw).pathname
        : raw.split("?")[0];
      if (pathname?.startsWith("/")) return pathname;
    } catch {
      // Ignore malformed header values.
    }
  }
  return null;
}
