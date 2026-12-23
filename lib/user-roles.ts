import {
  USER_ROLE_ADMIN,
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
  USER_ROLE_USER,
} from "@/lib/constants";

export const USER_ROLE_CODES = [
  USER_ROLE_USER,
  USER_ROLE_OWNER,
  USER_ROLE_ADMIN,
  USER_ROLE_PLATEFORMADMIN,
] as const;

export type UserRoleCode = (typeof USER_ROLE_CODES)[number];

export function isUserRoleCode(value: unknown): value is UserRoleCode {
  return (
    typeof value === "string" &&
    (USER_ROLE_CODES as readonly string[]).includes(value)
  );
}

/** PostgREST embed of `user_roles(code)` is an object or a one-element array. */
export function roleCodeFromJoin(value: unknown): string | null {
  if (Array.isArray(value)) {
    return roleCodeFromJoin(value[0]);
  }
  if (
    value !== null &&
    typeof value === "object" &&
    "code" in value &&
    typeof (value as { code: unknown }).code === "string"
  ) {
    const code = (value as { code: string }).code.trim();
    return code.length > 0 ? code : null;
  }
  return null;
}

export type UserWithRoleRow = {
  id: string;
  full_name: string | null;
  email: string;
  deleted_at?: string | null;
  user_roles: unknown;
};

export type UserWithRole = {
  id: string;
  full_name: string;
  email: string;
  role_name: UserRoleCode;
};

export function mapUserWithRoleRow(row: UserWithRoleRow): UserWithRole | null {
  if (row.deleted_at) {
    return null;
  }
  const roleName = roleCodeFromJoin(row.user_roles);
  if (!isUserRoleCode(roleName)) {
    return null;
  }
  return {
    id: row.id,
    full_name: (row.full_name ?? "").trim(),
    email: (row.email ?? "").trim(),
    role_name: roleName,
  };
}

export function countLivePlatformAdmins(users: readonly UserWithRole[]): number {
  return users.filter((user) => user.role_name === USER_ROLE_PLATEFORMADMIN)
    .length;
}

/** Confirmation label when email may be blank. */
export function userRoleConfirmLabel(
  user: Pick<UserWithRole, "email" | "full_name" | "id">,
): string {
  const email = user.email.trim();
  if (email) return email;
  const name = user.full_name.trim();
  if (name) return name;
  return user.id;
}

/**
 * True when demoting this live platform admin would leave zero live
 * platform admins, using an exact live count rather than a page of rows.
 */
export function isLastLivePlatformAdminDemotion(
  currentRole: UserRoleCode | null,
  nextRole: UserRoleCode,
  livePlatformAdminCount: number,
): boolean {
  return (
    currentRole === USER_ROLE_PLATEFORMADMIN &&
    nextRole !== USER_ROLE_PLATEFORMADMIN &&
    livePlatformAdminCount <= 1
  );
}
