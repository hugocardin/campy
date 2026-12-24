export type GuestAssistantCheckoutLink = {
  href: string;
  labelKey: "openCheckout" | "openMatchingSite";
  siteName: string | null;
  stayLabel: string | null;
};

type ToolCheckoutOutput = {
  checkoutHref?: unknown;
  pending?: unknown;
  site?: unknown;
  siteName?: unknown;
  checkIn?: unknown;
  lastNight?: unknown;
  seasonName?: unknown;
  seasonStart?: unknown;
  seasonEnd?: unknown;
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function siteNameFrom(output: ToolCheckoutOutput): string | null {
  const direct = text(output.siteName);
  if (direct) return direct;
  if (output.site && typeof output.site === "object" && !Array.isArray(output.site)) {
    return text((output.site as { name?: unknown }).name);
  }
  return null;
}

function stayLabelFrom(output: ToolCheckoutOutput): string | null {
  const checkIn = text(output.checkIn);
  const lastNight = text(output.lastNight);
  if (checkIn && lastNight) return `${checkIn} – ${lastNight}`;
  const seasonName = text(output.seasonName);
  if (seasonName) return seasonName;
  const seasonStart = text(output.seasonStart);
  const seasonEnd = text(output.seasonEnd);
  if (seasonStart && seasonEnd) return `${seasonStart} – ${seasonEnd}`;
  return null;
}

/** Collect booking links, upgrading a matching site to checkout after a hold. */
export function collectGuestAssistantCheckoutLinks(
  messages: { parts: { type: string; output?: unknown }[] }[],
): GuestAssistantCheckoutLink[] {
  const links = new Map<string, GuestAssistantCheckoutLink>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (!part.type.startsWith("tool-")) continue;
      const output = part.output as ToolCheckoutOutput | undefined;
      if (!output || typeof output.checkoutHref !== "string") continue;
      const href = output.checkoutHref;
      const existing = links.get(href);
      const pending = output.pending === true;
      const next: GuestAssistantCheckoutLink = {
        href,
        labelKey:
          pending || existing?.labelKey === "openCheckout"
            ? "openCheckout"
            : "openMatchingSite",
        siteName: siteNameFrom(output) ?? existing?.siteName ?? null,
        stayLabel: stayLabelFrom(output) ?? existing?.stayLabel ?? null,
      };
      links.set(href, next);
    }
  }
  return [...links.values()];
}
