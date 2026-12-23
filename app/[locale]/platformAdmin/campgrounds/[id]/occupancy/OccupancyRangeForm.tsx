"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  OCCUPANCY_QUERY_FROM,
  OCCUPANCY_QUERY_LAST_NIGHT,
} from "@/lib/campground-occupancy";
import { useTranslations } from "next-intl";
import { useState } from "react";

type Props = {
  from: string;
  lastNight: string;
};

/**
 * GET form so the server page re-fetches occupancy for the chosen nights.
 */
export default function OccupancyRangeForm({ from, lastNight }: Props) {
  const t = useTranslations("sites.occupancy");
  const [fromValue, setFromValue] = useState(from);

  return (
    <form
      method="get"
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-sm sm:flex-row sm:items-end"
    >
      <div className="space-y-2">
        <Label htmlFor="occupancy-from">{t("fromLabel")}</Label>
        <Input
          id="occupancy-from"
          name={OCCUPANCY_QUERY_FROM}
          type="date"
          required
          value={fromValue}
          onChange={(e) => setFromValue(e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="occupancy-last">{t("lastNightLabel")}</Label>
        <Input
          id="occupancy-last"
          name={OCCUPANCY_QUERY_LAST_NIGHT}
          type="date"
          required
          defaultValue={lastNight}
          min={fromValue || undefined}
        />
      </div>
      <Button type="submit">{t("applyRange")}</Button>
    </form>
  );
}
