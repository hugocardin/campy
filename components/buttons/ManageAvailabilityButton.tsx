"use client";

import { CalendarOff } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";

type ManageAvailabilityButtonProps = {
  href: string;
};

export function ManageAvailabilityButton({
  href,
}: ManageAvailabilityButtonProps) {
  const t = useTranslations("sites.availability");

  return (
    <Button asChild variant="outline">
      <Link href={href}>
        <CalendarOff className="mr-2 h-4 w-4" />
        {t("manage")}
      </Link>
    </Button>
  );
}
