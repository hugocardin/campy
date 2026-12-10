"use client";

import { CalendarRange } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";

type ManageParkAvailabilityButtonProps = {
  href: string;
};

export function ManageParkAvailabilityButton({
  href,
}: ManageParkAvailabilityButtonProps) {
  const t = useTranslations("sites.availability.bulk");

  return (
    <Button asChild variant="outline">
      <Link href={href}>
        <CalendarRange className="mr-2 h-4 w-4" />
        {t("manage")}
      </Link>
    </Button>
  );
}
