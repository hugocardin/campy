"use client";

import {
  parkOpsCardClass,
  parkOpsCardListClass,
  parkOpsEmptyClass,
  parkOpsTableWrapClass,
} from "@/components/park-ops/park-ops-list";
import FormattedRigLength from "@/components/rig-length/FormattedRigLength";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CampgroundAdmin } from "@/entities/campground-admin";
import { Site } from "@/entities/sites";
import { Link, useRouter } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { translateCode } from "@/lib/translate-code";
import { useTranslations } from "next-intl";

type Props = {
  campground: CampgroundAdmin;
  sites: Site[];
};

export default function SitesClient({ campground, sites }: Props) {
  const t_sites = useTranslations("sites");
  const router = useRouter();

  if (sites.length === 0) {
    return <p className={parkOpsEmptyClass}>{t_sites("noResult")}</p>;
  }

  return (
    <div className="space-y-4">
      <ul className={parkOpsCardListClass}>
        {sites.map((site) => (
          <li key={site.id}>
            <Link
              href={routes.platformAdmin.campgroundSiteView(
                campground.id,
                site.id,
              )}
              className={parkOpsCardClass}
            >
              <div className="flex items-start justify-between gap-3">
                <p className="font-medium">{site.name}</p>
                <p className="text-sm font-medium tabular-nums">
                  {site.price_per_night} {campground.currency}
                </p>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {translateCode(t_sites, "types", site.site_type_code)}
              </p>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">
                    {t_sites("form.maxRigLengthLabel")}
                  </dt>
                  <dd>
                    <FormattedRigLength feet={site.max_rig_length} />
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t_sites("form.minStayNightLabel")}
                  </dt>
                  <dd className="tabular-nums">{site.min_stay_nights}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t_sites("form.maxGuestsLabel")}
                  </dt>
                  <dd className="tabular-nums">{site.max_guests}</dd>
                </div>
              </dl>
            </Link>
          </li>
        ))}
      </ul>

      <div className={parkOpsTableWrapClass}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t_sites("form.nameLabel")}</TableHead>
              <TableHead>{t_sites("form.descriptionLabel")}</TableHead>
              <TableHead>{t_sites("form.siteTypeLabel")}</TableHead>
              <TableHead>{t_sites("form.maxRigLengthLabel")}</TableHead>
              <TableHead>
                {t_sites("form.pricePerNightLabel")} ({campground.currency})
              </TableHead>
              <TableHead>{t_sites("form.minStayNightLabel")}</TableHead>
              <TableHead>{t_sites("form.maxGuestsLabel")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sites.map((site) => (
              <TableRow
                key={site.id}
                className="cursor-pointer"
                onClick={() => {
                  router.push(
                    routes.platformAdmin.campgroundSiteView(
                      campground.id,
                      site.id,
                    ),
                  );
                }}
              >
                <TableCell className="font-medium">{site.name}</TableCell>
                <TableCell>{site.description}</TableCell>
                <TableCell>
                  {translateCode(t_sites, "types", site.site_type_code)}
                </TableCell>
                <TableCell>
                  <FormattedRigLength feet={site.max_rig_length} />
                </TableCell>
                <TableCell className="tabular-nums">
                  {site.price_per_night} {campground.currency}
                </TableCell>
                <TableCell className="tabular-nums">
                  {site.min_stay_nights}
                </TableCell>
                <TableCell className="tabular-nums">{site.max_guests}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
