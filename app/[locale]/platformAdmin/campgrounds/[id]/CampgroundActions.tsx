"use client";

import {
  activateCampgroundAction,
  deleteCampgroundAction,
  inactivateCampgroundAction,
} from "@/app/actions/campgrounds-admin";
import { EditButton } from "@/components/buttons/EditButton";
import { ManageAgeBandsButton } from "@/components/buttons/ManageAgeBandsButton";
import { ManageAmenitiesButton } from "@/components/buttons/ManageAmenitiesButton";
import { ManageParkAvailabilityButton } from "@/components/buttons/ManageParkAvailabilityButton";
import { ManageParkOccupancyButton } from "@/components/buttons/ManageParkOccupancyButton";
import { ManageSitesButton } from "@/components/buttons/ManageSitesButton";
import { DeleteButtonWithConfirmation } from "@/components/dialogs/DeleteButtonWithConfirmation";
import { Button } from "@/components/ui/button";
import { CampgroundAdmin } from "@/entities/campground-admin";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { Power, PowerOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { useState, useTransition } from "react";

type CampgroundActionsProps = {
  campground: CampgroundAdmin;
  /** Hard-delete stays platform_admin-only (Hugo E1). */
  allowDelete?: boolean;
  /** Activate/inactivate stays platform_admin-only (Hugo E1). */
  allowActivate?: boolean;
};

export function CampgroundActions({
  campground,
  allowDelete = false,
  allowActivate = false,
}: CampgroundActionsProps) {
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const t_campgrounds = useTranslations("campgrounds");

  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const handleToggleStatus = () => {
    const action = campground.active
      ? inactivateCampgroundAction
      : activateCampgroundAction;
    const confirmMessage = t_campgrounds("actions.confirmDeActivateAction", {
      action: campground.active ? "deactivate" : "activate",
      name: campground.name,
    });

    if (!confirm(confirmMessage)) return;

    setError(null);

    startTransition(async () => {
      const result = await action(campground.id);
      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(result.errorCode, t_errors, tc("error"), result.details),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
      } else {
        router.refresh();
      }
    });
  };

  const handleDelete = () => {
    setError(null);
    startTransition(async () => {
      const result = await deleteCampgroundAction(campground.id);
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
      router.push(routes.platformAdmin.campgrounds());
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {allowDelete ? (
          <DeleteButtonWithConfirmation
            disabled={isPending || campground.active}
            title={t_campgrounds("actions.deleteCampgroundTitle")}
            description={t_campgrounds("actions.deleteCampgroundDescription", {
              name: campground.name,
            })}
            onConfirm={handleDelete}
          />
        ) : null}

        {allowActivate ? (
          <Button
            variant={campground.active ? "destructive" : "outline-success"}
            onClick={handleToggleStatus}
            disabled={isPending}
          >
            {campground.active ? (
              <>
                <PowerOff className="mr-2 h-4 w-4" />
                {t_campgrounds("actions.deactivate")}
              </>
            ) : (
              <>
                <Power className="mr-2 h-4 w-4" />
                {t_campgrounds("actions.activate")}
              </>
            )}
          </Button>
        ) : null}

        <ManageAmenitiesButton
          href={routes.platformAdmin.campgroundAmenities(campground.id)}
        ></ManageAmenitiesButton>

        <ManageAgeBandsButton
          href={routes.platformAdmin.campgroundAgeBands(campground.id)}
        />

        <ManageSitesButton
          href={routes.platformAdmin.campgroundSites(campground.id)}
        ></ManageSitesButton>

        <ManageParkAvailabilityButton
          href={routes.platformAdmin.campgroundAvailability(campground.id)}
        />

        <ManageParkOccupancyButton
          href={routes.platformAdmin.campgroundOccupancy(campground.id)}
        />

        <EditButton
          href={routes.platformAdmin.campgroundEdit(campground.id)}
        ></EditButton>
      </div>

      {error && (
        <div className="text-sm text-destructive text-right md:text-left max-w-75 md:max-w-none whitespace-pre-line">
          {error}
        </div>
      )}
    </div>
  );
}
