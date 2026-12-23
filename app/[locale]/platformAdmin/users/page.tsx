import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { BackHeader } from "@/components/layout/back-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getUsersWithRoles } from "@/data/users/get-users-with-roles";
import {
  DbErrorCode,
  getActionErrorId,
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { Suspense } from "react";
import UsersClient from "./UsersClient";

const PAGE_NAMESPACE = "users.AdminUsersPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.users());

export default async function UsersAdminPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const tc = await getTranslations("common");
  const t_errors = await getTranslations("errors");

  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return redirect({
      href:
        auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
          ? routes.auth()
          : routes.home(),
      locale,
    });
  }

  const usersResult = await getUsersWithRoles();

  let loadError: string | null = null;
  if (!usersResult.success) {
    loadError = withErrorReference(
      translateErrorCode(
        usersResult.errorCode,
        t_errors,
        t("loadError"),
        usersResult.details,
      ),
      usersResult.details,
      (errorId) => tc("errorReference", { errorId }),
    );
  }

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.platformAdmin.root()}
      />

      {loadError ? (
        <ErrorAlert
          errorMsg={loadError}
          errorId={
            usersResult.success
              ? null
              : (getActionErrorId(usersResult.details) ?? null)
          }
        />
      ) : (
        <Suspense
          fallback={
            <div className="space-y-6">
              <Skeleton className="h-10 w-full max-w-md" />
              <Skeleton className="h-50 w-full" />
            </div>
          }
        >
          <UsersClient
            currentUserId={auth.data.userId}
            initialUsers={usersResult.success ? usersResult.data.users : []}
            livePlatformAdminCount={
              usersResult.success
                ? usersResult.data.livePlatformAdminCount
                : 0
            }
            totalCount={
              usersResult.success ? usersResult.data.totalCount : 0
            }
            truncated={
              usersResult.success ? usersResult.data.truncated : false
            }
          />
        </Suspense>
      )}
    </div>
  );
}
