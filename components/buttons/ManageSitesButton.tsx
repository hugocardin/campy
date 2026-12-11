"use client";

import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { Tent } from "lucide-react";
import { useTranslations } from "next-intl";

type ManageSitesButtonProps = {
  href: string;
};

export function ManageSitesButton({ href }: ManageSitesButtonProps) {
  const t_sites = useTranslations("sites");

  return (
    <Button asChild variant="outline">
      <Link href={href}>
        <Tent className="mr-2 h-4 w-4" />
        {t_sites("plural")}
      </Link>
    </Button>
  );
}
