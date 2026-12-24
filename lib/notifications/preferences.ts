import {
  eventTypesForRole,
  findNotificationEvent,
  NOTIFICATION_EVENT_TYPES,
  type NotificationEventDefinition,
} from "@/lib/notifications/registry";

export type EventRuntimeSettings = {
  critical: boolean;
  enabled: boolean;
  defaultInApp: boolean;
  defaultEmail: boolean;
};

export type UserChannelPreference = {
  inApp: boolean;
  email: boolean;
};

export type DeliveryDecision = {
  inApp: boolean;
  email: boolean;
};

function runtimeFromDefinition(
  event: NotificationEventDefinition,
  override?: Partial<EventRuntimeSettings> | null,
): EventRuntimeSettings {
  return {
    critical: override?.critical ?? event.critical,
    enabled: override?.enabled ?? true,
    defaultInApp: override?.defaultInApp ?? event.defaultInApp,
    defaultEmail: override?.defaultEmail ?? event.defaultEmail,
  };
}

/**
 * Decide which channels fire for one event and one user.
 * Disabled events send nothing. Critical events always send both channels.
 * Otherwise a saved preference wins, then the event default (on).
 */
export function resolveDeliveryChannels(input: {
  eventKey: string;
  preference?: UserChannelPreference | null;
  settings?: Partial<EventRuntimeSettings> | null;
  /** Used only when no preference row exists for new_message email. */
  legacyEmailOnNewMessage?: boolean | null;
  registry?: readonly NotificationEventDefinition[];
}): DeliveryDecision {
  const event = findNotificationEvent(input.eventKey, input.registry);
  if (!event) return { inApp: false, email: false };
  const runtime = runtimeFromDefinition(event, input.settings);
  if (!runtime.enabled) return { inApp: false, email: false };
  if (runtime.critical) return { inApp: true, email: true };

  if (input.preference) {
    return {
      inApp: input.preference.inApp === true,
      email: input.preference.email === true,
    };
  }

  const emailDefault =
    input.eventKey === "new_message" &&
    typeof input.legacyEmailOnNewMessage === "boolean"
      ? input.legacyEmailOnNewMessage
      : runtime.defaultEmail;

  return {
    inApp: runtime.defaultInApp === true,
    email: emailDefault === true,
  };
}

export type SettingsGridRow = {
  key: string;
  copyKey: string;
  critical: boolean;
  enabled: boolean;
  locked: boolean;
  inApp: boolean;
  email: boolean;
};

/**
 * Settings grid rows for one role. Driven only by the registry plus
 * optional runtime overrides and saved preferences.
 */
export function buildNotificationSettingsGrid(input: {
  role: string | null | undefined;
  preferences?: Record<string, UserChannelPreference | undefined>;
  settings?: Record<string, Partial<EventRuntimeSettings> | undefined>;
  legacyEmailOnNewMessage?: boolean | null;
  registry?: readonly NotificationEventDefinition[];
}): SettingsGridRow[] {
  const registry = input.registry ?? NOTIFICATION_EVENT_TYPES;
  return eventTypesForRole(input.role, registry).map((event) => {
    const runtime = runtimeFromDefinition(
      event,
      input.settings?.[event.key] ?? null,
    );
    const locked = runtime.critical;
    const saved = input.preferences?.[event.key];
    let inApp = runtime.defaultInApp;
    let email = runtime.defaultEmail;
    if (saved) {
      inApp = saved.inApp;
      email = saved.email;
    } else if (
      event.key === "new_message" &&
      typeof input.legacyEmailOnNewMessage === "boolean"
    ) {
      email = input.legacyEmailOnNewMessage;
    }
    if (locked) {
      inApp = true;
      email = true;
    }
    return {
      key: event.key,
      copyKey: event.copyKey,
      critical: runtime.critical,
      enabled: runtime.enabled,
      locked,
      inApp,
      email,
    };
  });
}
