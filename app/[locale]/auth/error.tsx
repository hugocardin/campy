"use client";

import { RouteErrorPanel } from "@/components/status/RouteErrorPanel";
import { useTranslations } from "next-intl";

export default function AuthError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("common");
  return (
    <RouteErrorPanel
      error={error}
      reset={reset}
      title={t("authLoadErrorTitle")}
      description={t("authLoadErrorDescription")}
    />
  );
}
