"use client";

import SitePhotosAdmin from "@/components/media/SitePhotosAdmin";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Amenity } from "@/entities/amenity";
import { CampgroundAdmin } from "@/entities/campground-admin";
import { Site } from "@/entities/sites";
import FormattedRigLength from "@/components/rig-length/FormattedRigLength";
import {
  ELECTRICITY_AMP_MESSAGE_KEYS,
  formatElectricityAmpsWithLabels,
} from "@/lib/electricity-amps";
import {
  formatPricingRulesForEditor,
  isEmptyPricingRules,
} from "@/lib/site-pricing-rules";
import { translateCode } from "@/lib/translate-code";
import { useTranslations } from "next-intl";

type Props = {
  campground: CampgroundAdmin;
  site: Site;
  amenities: Amenity[];
};

export default function SiteViewClient({
  campground,
  site,
  amenities,
}: Props) {
  const tc = useTranslations("common");
  const t_sites = useTranslations("sites");
  const t_amenities = useTranslations("amenities");

  const groupedAndSorted = amenities.reduce(
    (acc, amenity) => {
      const category = amenity.category_code?.trim();
      if (!acc[category]) acc[category] = [];
      acc[category].push(amenity);
      return acc;
    },
    {} as Record<string, Amenity[]>,
  );

  // Sort categories and amenities inside each
  const sortedGroupedAmenities = Object.fromEntries(
    Object.entries(groupedAndSorted)
      .sort(([catA], [catB]) => catA.localeCompare(catB))
      .map(([category, items]) => [
        category,
        items.sort((a, b) => a.code.localeCompare(b.code)),
      ]),
  );

  return (
    <div className="space-y-10">
      <SitePhotosAdmin
        campgroundId={campground.id}
        siteId={site.id}
        photos={site.photos}
      />

      {/* Details */}
      <Card>
        <CardHeader>
          <CardTitle>{tc("details")}</CardTitle>
        </CardHeader>

        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-10">
            {/* Left column */}
            <div className="space-y-6">
              <div>
                <h3 className="text-sm font-medium text-muted-foreground mb-1">
                  {t_sites("form.nameLabel")}
                </h3>
                <p className="whitespace-pre-wrap leading-relaxed">
                  {site.name}
                </p>
              </div>

              <div>
                <h3 className="text-sm font-medium text-muted-foreground mb-1">
                  {t_sites("form.descriptionLabel")}
                </h3>
                <p className="whitespace-pre-wrap leading-relaxed">
                  {site.description}
                </p>
              </div>

              <div>
                <h3 className="text-sm font-medium text-muted-foreground mb-1">
                  {t_sites("form.siteTypeLabel")}
                </h3>
                <p className="whitespace-pre-wrap leading-relaxed">
                  {translateCode(t_sites, "types", site.site_type_code)}
                </p>
              </div>
            </div>

            {/* Right column */}
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-6">
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">
                    {t_sites("form.pricePerNightLabel")}
                  </h3>
                  <p>
                    {site.price_per_night} {campground.currency}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t_sites("form.priceCurrencyHint", {
                      currency: campground.currency,
                    })}
                  </p>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">
                    {t_sites("form.minStayNightLabel")}
                  </h3>
                  <p>{site.min_stay_nights}</p>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">
                    {t_sites("form.maxGuestsLabel")}
                  </h3>
                  <p>{site.max_guests}</p>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">
                    {t_sites("form.maxPetsLabel")}
                  </h3>
                  <p>
                    {site.max_pets == null
                      ? t_sites("form.maxPetsUnset")
                      : site.max_pets}
                  </p>
                </div>
              </div>

              {!site.site_type_is_lodging ? (
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">
                    {t_sites("form.maxRigLengthLabel")}
                  </h3>
                  <p>
                    <FormattedRigLength feet={site.max_rig_length} />
                  </p>
                </div>
              ) : null}
              {site.site_type_allows_driveway ? (
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">
                    {t_sites("form.drivewayLabel")}
                  </h3>
                  <p>
                    {site.driveway_type === "PULL_THROUGH"
                      ? t_sites("form.drivewayPullThrough")
                      : site.driveway_type === "BACK_IN"
                        ? t_sites("form.drivewayBackIn")
                        : t_sites("form.drivewayPlaceholder")}
                  </p>
                </div>
              ) : null}

              <div>
                <h3 className="text-sm font-medium text-muted-foreground mb-1">
                  {t_sites("form.electricityAmpsLabel")}
                </h3>
                <p>
                  {(() => {
                    const amps = formatElectricityAmpsWithLabels(
                      site.electricity_amps,
                      (amp) =>
                        t_sites(
                          `electricityAmps.${ELECTRICITY_AMP_MESSAGE_KEYS[amp]}`,
                        ),
                    );
                    return amps != null
                      ? amps
                      : t_sites("electricityAmps.none");
                  })()}
                </p>
              </div>

              <div>
                <h3 className="text-sm font-medium text-muted-foreground mb-1">
                  {t_sites("form.pricingRulesLabel")}
                </h3>
                {site.pricing_rules_unexpected ? (
                  <p className="text-sm text-warning">
                    {t_sites("form.pricingRulesUnexpected")}
                  </p>
                ) : site.pricing_rules === undefined ||
                  isEmptyPricingRules(site.pricing_rules) ? (
                  <p className="text-sm text-muted-foreground italic">
                    {t_sites("form.pricingRulesEmpty")}
                  </p>
                ) : (
                  <pre className="mt-1 overflow-x-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre">
                    {formatPricingRulesForEditor(site.pricing_rules)}
                  </pre>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  {t_sites("form.pricingRulesViewHint")}
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Amenities Section */}
      <Card>
        <CardHeader>
          <CardTitle>{t_amenities("plural")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-8 pt-2">
          {amenities.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">
              {t_amenities("noResult")}
            </p>
          ) : (
            <div className="space-y-6">
              {Object.entries(sortedGroupedAmenities).map(
                ([category, items]) => {
                  return (
                    <div key={category} className="pb-2">
                      <h4 className="font-medium text-base mb-2.5 capitalize border-b pb-1 border-muted">
                        {category.replace(/_/g, " ")}
                      </h4>
                      <div className="flex flex-wrap gap-2.5">
                        {items.map((amenity) => (
                          <Badge
                            key={amenity.id}
                            variant="secondary"
                            className="text-sm px-3 py-1"
                          >
                            {amenity.code}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  );
                },
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
