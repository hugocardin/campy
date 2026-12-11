"use client";

import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { BarChart3 } from "lucide-react";
import { useTranslations } from "next-intl";

type ManageParkOccupancyButtonProps = {
  href: string;
};

export function ManageParkOccupancyButton({
  href,
}: ManageParkOccupancyButtonProps) {
  const t = useTranslations("sites.occupancy");

  return (
    <Button asChild variant="outline">
      <Link href={href}>
        <BarChart3 className="mr-2 h-4 w-4" />
        {t("manage")}
      </Link>
    </Button>
  );
}
