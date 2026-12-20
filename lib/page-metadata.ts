import { bilingualAlternates } from "@/lib/locale-alternates";
import { getTranslations } from "next-intl/server";
import type { Metadata } from "next";

export async function generatePageMetadata(
  namespace: string,
  pathname: string,
  titleKey = "meta.title",
  descriptionKey = "meta.description",
): Promise<Metadata> {
  const t = await getTranslations(namespace);
  return {
    title: t(titleKey),
    description: t(descriptionKey),
    alternates: await bilingualAlternates(pathname),
  };
}
