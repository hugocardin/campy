import {
  CAMPGROUND_COVER_PLACEHOLDER,
  normalizeParkMediaUrl,
  normalizeSitePhotoUrls,
} from "@/lib/park-media";

/**
 * Ordered hero URLs: cover first (when it is a park-media URL), then gallery
 * photos that are not already the cover. Empty input uses the guest placeholder
 * so the hero still has a picture when a park has no photos.
 */
export function campgroundHeroPhotoUrls(
  coverPhoto: string | null | undefined,
  galleryPhotos: unknown,
  supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
): { urls: string[]; usedPlaceholder: boolean } {
  const cover = normalizeParkMediaUrl(coverPhoto, supabaseUrl);
  const gallery = normalizeSitePhotoUrls(galleryPhotos, supabaseUrl);
  const urls: string[] = [];
  if (cover) urls.push(cover);
  for (const url of gallery) {
    if (!urls.includes(url)) urls.push(url);
  }
  if (urls.length === 0) {
    return { urls: [CAMPGROUND_COVER_PLACEHOLDER], usedPlaceholder: true };
  }
  return { urls, usedPlaceholder: false };
}

/** True when PostgREST/Postgres says `campgrounds.photos` is not in this project. */
export function isMissingCampgroundPhotosColumn(error: {
  code?: string | null;
  message?: string | null;
} | null): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  const message = (error.message ?? "").toLowerCase();
  if (code === "42703" || code === "PGRST204") {
    return message.includes("photos");
  }
  return (
    message.includes("campgrounds.photos") ||
    (message.includes("photos") && message.includes("does not exist")) ||
    (message.includes("photos") && message.includes("schema cache"))
  );
}
