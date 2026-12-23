"use client";

import {
  parkOpsCardClass,
  parkOpsCardListClass,
  parkOpsEmptyClass,
  parkOpsTableWrapClass,
} from "@/components/park-ops/park-ops-list";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CampgroundAdmin } from "@/entities/campground-admin";
import { Link, useRouter } from "@/i18n/navigation";
import { formatListingCampgroundLocation } from "@/lib/format-campground-location";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "next-intl";

type Props = {
  campgrounds: CampgroundAdmin[];
};

export default function CampgroundsClient({ campgrounds }: Props) {
  const t = useTranslations("campgrounds");
  const tOps = useTranslations("campgrounds.parkOps");
  const locale = useLocale();
  const router = useRouter();

  if (campgrounds.length === 0) {
    return <p className={parkOpsEmptyClass}>{t("noResult")}</p>;
  }

  return (
    <div className="space-y-4">
      <ul className={parkOpsCardListClass}>
        {campgrounds.map((campground) => (
          <li key={campground.id}>
            <Link
              href={routes.platformAdmin.campgroundView(campground.id)}
              className={parkOpsCardClass}
            >
              <div className="flex items-start justify-between gap-3">
                <p
                  className={cn(
                    "font-medium",
                    !campground.active && "text-muted-foreground italic",
                  )}
                >
                  {campground.name}
                </p>
                <Badge
                  variant="outline"
                  className={
                    campground.active
                      ? "border-primary-border bg-primary-soft text-primary"
                      : "border-warning/40 bg-warning/15 text-warning"
                  }
                >
                  {campground.active ? t("form.active") : t("form.inactive")}
                </Badge>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">
                {formatListingCampgroundLocation(
                  {
                    city: campground.city,
                    province: campground.province,
                    country: campground.country,
                    postalCode: campground.postalCode,
                  },
                  locale,
                )}
              </p>
              <p className="mt-1 text-sm">
                {campground.owner_full_name
                  ? `${campground.owner_full_name} (${campground.owner_email})`
                  : campground.owner_email}
              </p>
              {campground.phone ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  {campground.phone}
                </p>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>

      <div className={parkOpsTableWrapClass}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("form.nameLabel")}</TableHead>
              <TableHead>{t("form.locationLabel")}</TableHead>
              <TableHead>{t("form.ownerLabel")}</TableHead>
              <TableHead>{t("form.phoneLabel")}</TableHead>
              <TableHead>{tOps("statusLabel")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {campgrounds.map((campground) => (
              <TableRow
                key={campground.id}
                className="cursor-pointer"
                onClick={() => {
                  router.push(
                    routes.platformAdmin.campgroundView(campground.id),
                  );
                }}
              >
                <TableCell
                  className={cn(
                    "font-medium",
                    !campground.active && "text-muted-foreground italic",
                  )}
                >
                  {campground.name}
                </TableCell>
                <TableCell>
                  {formatListingCampgroundLocation(
                  {
                    city: campground.city,
                    province: campground.province,
                    country: campground.country,
                    postalCode: campground.postalCode,
                  },
                  locale,
                )}
                </TableCell>
                <TableCell>
                  {campground.owner_full_name
                    ? `${campground.owner_full_name} (${campground.owner_email})`
                    : campground.owner_email}
                </TableCell>
                <TableCell>{campground.phone}</TableCell>
                <TableCell>
                  {campground.active ? t("form.active") : t("form.inactive")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
