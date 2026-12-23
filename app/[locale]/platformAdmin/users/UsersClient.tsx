"use client";

import { setUserRoleAction } from "@/app/actions/user-roles";
import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import {
  countLivePlatformAdmins,
  isUserRoleCode,
  USER_ROLE_CODES,
  type UserRoleCode,
  type UserWithRole,
} from "@/lib/user-roles";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

type Props = {
  initialUsers: UserWithRole[];
};

function draftsFromUsers(users: UserWithRole[]): Record<string, UserRoleCode> {
  return Object.fromEntries(users.map((user) => [user.id, user.role_name]));
}

export default function UsersClient({ initialUsers }: Props) {
  const tc = useTranslations("common");
  const t = useTranslations("users");
  const t_errors = useTranslations("errors");
  const router = useRouter();

  const usersKey = initialUsers
    .map((user) => `${user.id}:${user.role_name}`)
    .join("|");
  const [drafts, setDrafts] = useState(() => draftsFromUsers(initialUsers));
  const [appliedUsersKey, setAppliedUsersKey] = useState(usersKey);
  const [filter, setFilter] = useState("");
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<UserWithRole | null>(null);

  if (usersKey !== appliedUsersKey) {
    setAppliedUsersKey(usersKey);
    setDrafts(draftsFromUsers(initialUsers));
  }

  const platformAdminCount = countLivePlatformAdmins(initialUsers);

  const visibleUsers = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return initialUsers;
    return initialUsers.filter((user) => {
      return (
        user.email.toLowerCase().includes(needle) ||
        user.full_name.toLowerCase().includes(needle)
      );
    });
  }, [filter, initialUsers]);

  const roleLabel = (code: UserRoleCode) => t(`roles.${code}`);

  const handleConfirm = async () => {
    if (!pending) return;
    const nextRole = drafts[pending.id];
    if (!nextRole || nextRole === pending.role_name) {
      setPending(null);
      return;
    }

    setSubmittingId(pending.id);
    setError(null);

    const result = await setUserRoleAction({
      userId: pending.id,
      roleCode: nextRole,
    });

    if (!result.success) {
      setError(
        withErrorReference(
          translateErrorCode(
            result.errorCode,
            t_errors,
            tc("error"),
            result.details,
          ),
          result.details,
          (errorId) => tc("errorReference", { errorId }),
        ),
      );
      setDrafts((current) => ({
        ...current,
        [pending.id]: pending.role_name,
      }));
    } else {
      router.refresh();
    }

    setSubmittingId(null);
    setPending(null);
  };

  return (
    <div className="space-y-6">
      <ErrorAlert errorMsg={error} />

      <div className="max-w-md space-y-2">
        <Label htmlFor="user-filter">{t("filterPlaceholder")}</Label>
        <Input
          id="user-filter"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t("filterPlaceholder")}
        />
      </div>

      {visibleUsers.length === 0 ? (
        <div className="rounded-lg border border-dashed p-10 text-center">
          <p className="text-muted-foreground text-lg font-medium">
            {t("noResult")}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead>{t("table.email")}</TableHead>
                <TableHead>{t("table.role")}</TableHead>
                <TableHead>{t("table.assign")}</TableHead>
                <TableHead className="text-right">{tc("actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleUsers.map((user) => {
                const draft = drafts[user.id] ?? user.role_name;
                const isLastPlatformAdmin =
                  user.role_name === USER_ROLE_PLATEFORMADMIN &&
                  platformAdminCount === 1;
                const unchanged = draft === user.role_name;
                const busy = submittingId === user.id;

                return (
                  <TableRow key={user.id}>
                    <TableCell className="font-medium">
                      {user.full_name || t("table.unnamed")}
                    </TableCell>
                    <TableCell>{user.email}</TableCell>
                    <TableCell>{roleLabel(user.role_name)}</TableCell>
                    <TableCell>
                      <Select
                        value={draft}
                        disabled={busy || submittingId !== null}
                        onValueChange={(value) => {
                          if (isUserRoleCode(value)) {
                            setDrafts((current) => ({
                              ...current,
                              [user.id]: value,
                            }));
                          }
                        }}
                      >
                        <SelectTrigger
                          className="w-[220px]"
                          aria-label={t("table.assign")}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {USER_ROLE_CODES.map((code) => (
                            <SelectItem
                              key={code}
                              value={code}
                              disabled={
                                isLastPlatformAdmin &&
                                code !== USER_ROLE_PLATEFORMADMIN
                              }
                            >
                              {roleLabel(code)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {isLastPlatformAdmin ? (
                        <p className="mt-2 max-w-xs text-xs text-muted-foreground">
                          {t("lastPlatformAdminHint")}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          unchanged || busy || submittingId !== null
                        }
                        title={unchanged ? t("saveUnchanged") : undefined}
                        onClick={() => setPending(user)}
                      >
                        {busy ? tc("processing") : t("actions.saveRole")}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("actions.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {pending
                ? t("actions.confirm", {
                    email: pending.email,
                    fromRole: roleLabel(pending.role_name),
                    toRole: roleLabel(
                      drafts[pending.id] ?? pending.role_name,
                    ),
                  })
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleConfirm}>
              {tc("confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
