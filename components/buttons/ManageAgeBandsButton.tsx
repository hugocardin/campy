"use client";

import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { Users } from "lucide-react";
import { useTranslations } from "next-intl";

type ManageAgeBandsButtonProps = {
  href: string;
};

export function ManageAgeBandsButton({ href }: ManageAgeBandsButtonProps) {
  const t = useTranslations("campgrounds.ageBands");

  return (
    <Button asChild variant="outline">
      <Link href={href}>
        <Users className="mr-2 h-4 w-4" />
        {t("manage")}
      </Link>
    </Button>
  );
}
