/**
 * Central notification event registry (#235).
 * Adding an event type means adding one entry here plus the code that fires it.
 * Settings grid, locked critical toggles, and preference checks all read this list.
 */

export const NOTIFICATION_ROLES = [
  "user",
  "owner",
  "admin",
  "platform_admin",
] as const;

export type NotificationRole = (typeof NOTIFICATION_ROLES)[number];

export const NOTIFICATION_CHANNELS = ["in_app", "email"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export type NotificationEventDefinition = {
  key: string;
  /** Who can receive this event, by Campy role. */
  roles: readonly NotificationRole[];
  critical: boolean;
  defaultInApp: boolean;
  defaultEmail: boolean;
  /** next-intl key under `notifications.events.<copyKey>`. */
  copyKey: string;
};

export const NOTIFICATION_EVENT_TYPES: readonly NotificationEventDefinition[] = [
  {
    key: "park_cancelled_booking",
    roles: NOTIFICATION_ROLES,
    critical: true,
    defaultInApp: true,
    defaultEmail: true,
    copyKey: "parkCancelledBooking",
  },
  {
    key: "booking_moved_site",
    roles: NOTIFICATION_ROLES,
    critical: true,
    defaultInApp: true,
    defaultEmail: true,
    copyKey: "bookingMovedSite",
  },
  {
    key: "new_message",
    roles: NOTIFICATION_ROLES,
    critical: false,
    defaultInApp: true,
    defaultEmail: true,
    copyKey: "newMessage",
  },
  {
    key: "new_booking",
    roles: ["owner", "admin", "platform_admin"],
    critical: false,
    defaultInApp: true,
    defaultEmail: true,
    copyKey: "newBooking",
  },
  {
    key: "guest_cancelled_booking",
    roles: ["owner", "admin", "platform_admin"],
    critical: false,
    defaultInApp: true,
    defaultEmail: true,
    copyKey: "guestCancelledBooking",
  },
];

export function isNotificationRole(value: unknown): value is NotificationRole {
  return (
    typeof value === "string" &&
    (NOTIFICATION_ROLES as readonly string[]).includes(value)
  );
}

export function eventTypesForRole(
  role: string | null | undefined,
  registry: readonly NotificationEventDefinition[] = NOTIFICATION_EVENT_TYPES,
): NotificationEventDefinition[] {
  if (!isNotificationRole(role)) return [];
  return registry.filter((event) => event.roles.includes(role));
}

export function findNotificationEvent(
  key: string,
  registry: readonly NotificationEventDefinition[] = NOTIFICATION_EVENT_TYPES,
): NotificationEventDefinition | undefined {
  return registry.find((event) => event.key === key);
}
