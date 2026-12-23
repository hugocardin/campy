"use client";

import { sweepOrphanParkMediaAction } from "@/app/actions/park-media";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

/**
 * Manual orphan sweep for park-media (#57). Periodic cron:
 * `/api/cron/park-media-orphan-sweep` (same fail-closed path).
 */
export function ParkMediaSweepCard() {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t = useTranslations("adminDashboard.parkMediaSweep");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  const handleSweep = () => {
    setError(null);
    setSummary(null);
    startTransition(async () => {
      const result = await sweepOrphanParkMediaAction();
      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              t_errors,
              tc("error"),
              result.details,
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }
      let summary = t("result", {
        scanned: result.data.scanned,
        removed: result.data.removed,
        notRemoved: result.data.notRemoved,
        skippedYoung: result.data.skippedYoung,
      });
      if (result.data.skippedUnknownAge > 0) {
        summary = `${summary} ${t("skippedUnknownAgeHint", {
          skippedUnknownAge: result.data.skippedUnknownAge,
        })}`;
      }
      // One run-again hint only (stoppedEarly takes precedence over hasMore).
      if (result.data.stoppedEarly) {
        summary = `${summary} ${
          result.data.removed > 0
            ? t("stoppedEarlyHint")
            : t("stoppedEarlyNoRemovalsHint")
        }`;
      } else if (result.data.hasMore) {
        summary = `${summary} ${t("hasMoreHint")}`;
      }
      setSummary(summary);
    });
  };

  return (
    <Card className="max-w-xl border-border bg-card shadow-sm">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" disabled={isPending}>
            {isPending ? t("running") : t("run")}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("confirm")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleSweep}>
              {tc("confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {summary && (
        <p className="text-sm text-muted-foreground whitespace-pre-line">
          {summary}
        </p>
      )}
      {error && (
        <p className="text-sm text-destructive whitespace-pre-line">{error}</p>
      )}
      </CardContent>
    </Card>
  );
}
