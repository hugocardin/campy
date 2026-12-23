"use client";

import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import Image from "next/image";
import { useState } from "react";

type Props = {
  name: string;
  urls: string[];
  usedPlaceholder?: boolean;
};

export default function CampgroundHeroGallery({
  name,
  urls,
  usedPlaceholder = false,
}: Props) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage");
  const [activeIndex, setActiveIndex] = useState(0);
  const safeIndex = activeIndex < urls.length ? activeIndex : 0;
  const activeUrl = urls[safeIndex] ?? urls[0];
  const showStrip = urls.length > 1;

  if (!activeUrl) return null;

  return (
    <section aria-label={t("galleryLabel")} className="min-w-0 space-y-3">
      <div className="relative aspect-[16/9] w-full overflow-hidden rounded-xl bg-muted sm:aspect-[2/1]">
        <Image
          src={activeUrl}
          alt={usedPlaceholder ? "" : t("galleryPhotoAlt", { name })}
          fill
          className="object-cover"
          sizes="(max-width: 1280px) 100vw, 1280px"
          priority
        />
      </div>
      {showStrip ? (
        <ul className="flex max-w-full gap-2 overflow-x-auto pb-1">
          {urls.map((url, index) => {
            const selected = index === safeIndex;
            return (
              <li key={`${url}-${index}`} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveIndex(index)}
                  aria-label={t("gallerySelectPhoto", {
                    index: index + 1,
                    total: urls.length,
                  })}
                  aria-pressed={selected}
                  className={cn(
                    "relative h-16 w-24 overflow-hidden rounded-lg border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                    selected
                      ? "border-primary ring-2 ring-primary"
                      : "border-border hover:border-primary-border",
                  )}
                >
                  <Image
                    src={url}
                    alt=""
                    fill
                    className="object-cover"
                    sizes="96px"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
