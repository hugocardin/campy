"use client";

import {
  createSiteAvailabilityBlockAction,
  deleteSiteAvailabilityBlockAction,
} from "@/app/actions/site-availability";
import { DeleteButtonWithConfirmation } from "@/components/dialogs/DeleteButtonWithConfirmation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SiteAvailabilityBlock } from "@/entities/site-availability-block";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import {
  parseSiteAvailabilityBlockInput,
  SITE_AVAILABILITY_NOTE_MAX,
} from "@/lib/site-availability-blocks";
import { Loader2 } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  siteId: string;
  blocks: SiteAvailabilityBlock[];
};

export default function SiteAvailabilityClient({
  campgroundId,
  siteId,
  blocks,
}: Props) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t = useTranslations("sites.availability");
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  const [note, setNote] = useState("");

  const showError = (
    errorCode: Parameters<typeof translateErrorCode>[0],
    details?: Record<string, unknown>,
  ) => {
    setError(
      withErrorReference(
        translateErrorCode(errorCode, t_errors, tc("error"), details),
        details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  };

  const handleCreate = () => {
    setError(null);
    const parsed = parseSiteAvailabilityBlockInput({
      startsOn,
      endsOn,
      note,
    });
    if (!parsed.ok) {
      switch (parsed.reason) {
        case "invalid_start":
          setError(t("errors.invalidStart"));
          return;
        case "invalid_end":
          setError(t("errors.invalidEnd"));
          return;
        case "range":
          setError(t("errors.range"));
          return;
        case "too_long":
          setError(t("errors.tooLong"));
          return;
        case "note_too_long":
          setError(t("errors.noteTooLong", { max: SITE_AVAILABILITY_NOTE_MAX }));
          return;
        case "note_control":
          setError(t("errors.noteControl"));
          return;
      }
    }

    startTransition(async () => {
      const result = await createSiteAvailabilityBlockAction(
        campgroundId,
        siteId,
        {
          startsOn: parsed.startsOn,
          endsOn: parsed.endsOn,
          note: parsed.note,
        },
      );
      if (!result.success) {
        showError(result.errorCode, result.details);
        return;
      }
      setStartsOn("");
      setEndsOn("");
      setNote("");
      router.refresh();
    });
  };

  const handleDelete = (block: SiteAvailabilityBlock) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteSiteAvailabilityBlockAction(
        campgroundId,
        siteId,
        block.id,
      );
      if (!result.success) {
        showError(result.errorCode, result.details);
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="space-y-10">
      <Card>
        <CardHeader>
          <CardTitle>{t("addTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("rangeHint")}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-xl">
            <div className="space-y-2">
              <Label htmlFor="availability-starts-on">{t("startsOnLabel")}</Label>
              <Input
                id="availability-starts-on"
                type="date"
                value={startsOn}
                onChange={(e) => setStartsOn(e.target.value)}
                disabled={isPending}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="availability-ends-on">{t("endsOnLabel")}</Label>
              <Input
                id="availability-ends-on"
                type="date"
                value={endsOn}
                onChange={(e) => setEndsOn(e.target.value)}
                disabled={isPending}
                required
              />
            </div>
          </div>
          <div className="space-y-2 max-w-xl">
            <Label htmlFor="availability-note">{t("noteLabel")}</Label>
            <Input
              id="availability-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={isPending}
              maxLength={SITE_AVAILABILITY_NOTE_MAX}
              placeholder={t("notePlaceholder")}
            />
          </div>
          <Button type="button" onClick={handleCreate} disabled={isPending}>
            {isPending ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : null}
            {t("addBlock")}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("listTitle")}</CardTitle>
        </CardHeader>
        <CardContent>
          {blocks.length === 0 ? (
            <p className="text-muted-foreground italic">{t("empty")}</p>
          ) : (
            <ul className="divide-y divide-border">
              {blocks.map((block) => (
                <li
                  key={block.id}
                  className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 py-3"
                >
                  <div className="space-y-1">
                    <p className="font-medium">
                      {t("rangeLabel", {
                        start: block.starts_on,
                        end: block.ends_on,
                      })}
                    </p>
                    {block.note ? (
                      <p className="text-sm text-muted-foreground">
                        {block.note}
                      </p>
                    ) : null}
                  </div>
                  <DeleteButtonWithConfirmation
                    disabled={isPending}
                    title={t("deleteTitle")}
                    description={t("deleteDescription", {
                      start: block.starts_on,
                      end: block.ends_on,
                    })}
                    onConfirm={() => handleDelete(block)}
                  />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {error ? (
        <div className="text-sm text-destructive whitespace-pre-line">
          {error}
        </div>
      ) : null}
    </div>
  );
}
