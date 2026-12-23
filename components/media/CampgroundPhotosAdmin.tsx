"use client";

import {
  appendCampgroundPhotoAction,
  removeCampgroundPhotoAction,
} from "@/app/actions/park-media";
import {
  removeParkMediaPublicUrlBestEffort,
  uploadCampgroundGalleryPhotoFile,
} from "@/components/media/uploadParkMediaFile";
import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  PARK_MEDIA_ALLOWED_MIME,
  PARK_MEDIA_MAX_BYTES,
  PARK_MEDIA_MAX_CAMPGROUND_PHOTOS,
  isParkMediaPublicUrl,
  parkMediaMaxMb,
} from "@/lib/park-media";
import {
  MediaErrorCode,
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import Image from "next/image";
import { useRouter } from "@/i18n/navigation";
import { useRef, useState, useTransition, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";

type Props = {
  campgroundId: string;
  photos: string[];
};

export default function CampgroundPhotosAdmin({
  campgroundId,
  photos,
}: Props) {
  const t = useTranslations("campgrounds.media");
  const tc = useTranslations("common");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const atLimit = photos.length >= PARK_MEDIA_MAX_CAMPGROUND_PHOTOS;

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setError(null);
    if (file.size > PARK_MEDIA_MAX_BYTES) {
      setError(
        translateErrorCode(
          MediaErrorCode.MEDIA_FILE_TOO_LARGE,
          tErrors,
          tc("error"),
          { mb: parkMediaMaxMb() },
        ),
      );
      return;
    }

    startTransition(async () => {
      const uploaded = await uploadCampgroundGalleryPhotoFile(
        campgroundId,
        file,
      );
      if (!uploaded.ok) {
        setError(
          translateErrorCode(
            uploaded.errorCode,
            tErrors,
            tc("error"),
            uploaded.details,
          ),
        );
        return;
      }

      // Delete only on a clean !success. MEDIA_COMMIT_UNCERTAIN or a
      // thrown/lost response may have committed, so leave any orphan for
      // the #57 sweep rather than risk wiping a live photo.
      const result = await appendCampgroundPhotoAction(
        campgroundId,
        uploaded.publicUrl,
      ).catch(() => null);

      if (!result) {
        setError(t("confirmUncertain"));
        router.refresh();
        return;
      }
      if (!result.success) {
        if (result.errorCode === MediaErrorCode.MEDIA_COMMIT_UNCERTAIN) {
          setError(
            translateErrorCode(
              result.errorCode,
              tErrors,
              t("confirmUncertain"),
              result.details,
            ),
          );
          router.refresh();
          return;
        }
        await removeParkMediaPublicUrlBestEffort(uploaded.publicUrl);
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              tErrors,
              tc("error"),
              result.details,
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }
      router.refresh();
    });
  };

  const onRemove = (photoUrl: string) => {
    if (!confirm(t("galleryRemoveConfirm"))) return;
    setError(null);
    startTransition(async () => {
      const result = await removeCampgroundPhotoAction(campgroundId, photoUrl);
      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              tErrors,
              tc("error"),
              result.details,
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }
      router.refresh();
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("galleryTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t("galleryHint")}</p>

        {photos.length === 0 ? (
          <p className="text-sm text-muted-foreground italic">
            {t("galleryEmpty")}
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {photos.map((url) => {
              const isOurs = isParkMediaPublicUrl(url);
              return (
                <li key={url} className="space-y-2">
                  <div className="relative aspect-square overflow-hidden rounded-md bg-muted">
                    {isOurs ? (
                      <Image
                        src={url}
                        alt={t("galleryPhotoAlt")}
                        fill
                        className="object-cover"
                        sizes="160px"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center p-2 text-center text-xs text-muted-foreground">
                        {t("galleryForeignPhoto")}
                      </div>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={isPending}
                    onClick={() => onRemove(url)}
                  >
                    {t("galleryRemove")}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={inputRef}
            type="file"
            accept={PARK_MEDIA_ALLOWED_MIME.join(",")}
            className="sr-only"
            onChange={onFileChange}
            disabled={isPending || atLimit}
          />
          <Button
            type="button"
            disabled={isPending || atLimit}
            onClick={() => inputRef.current?.click()}
          >
            {t("galleryUpload")}
          </Button>
          <span className="text-sm text-muted-foreground">
            {t("galleryCount", {
              current: photos.length,
              max: PARK_MEDIA_MAX_CAMPGROUND_PHOTOS,
            })}
          </span>
        </div>

        {atLimit ? (
          <p className="text-sm text-muted-foreground">{t("galleryAtLimit")}</p>
        ) : null}

        <p className="text-xs text-muted-foreground">
          {t("fileConstraints", {
            mb: parkMediaMaxMb(),
          })}
        </p>

        <ErrorAlert errorMsg={error} />
      </CardContent>
    </Card>
  );
}
