import en from "@/messages/en/common.json";
import fr from "@/messages/fr/common.json";
import { routing } from "@/i18n/routing";
import { cookies, headers } from "next/headers";

function resolveRootNotFoundLocale(input: {
  cookieLocale?: string;
  acceptLanguage?: string | null;
}): "en" | "fr" {
  if (input.cookieLocale === "fr" || input.cookieLocale === "en") {
    return input.cookieLocale;
  }
  const accept = input.acceptLanguage?.split(",")[0]?.trim().toLowerCase() ?? "";
  if (accept === "fr" || accept.startsWith("fr-")) return "fr";
  return routing.defaultLocale === "fr" ? "fr" : "en";
}

/**
 * Root 404 for requests that never entered the locale layout (invalid
 * locale, unmatched root paths). Locale pages use `[locale]/not-found.tsx`.
 */
export default async function RootNotFound() {
  const cookieStore = await cookies();
  const headerStore = await headers();
  const locale = resolveRootNotFoundLocale({
    cookieLocale: cookieStore.get("NEXT_LOCALE")?.value,
    acceptLanguage: headerStore.get("accept-language"),
  });
  const t = locale === "fr" ? fr : en;
  const homeHref = locale === "fr" ? "/fr" : "/";

  return (
    <html lang={locale}>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: "system-ui, sans-serif",
          background: "#f7f4ee",
          color: "#1c1917",
          padding: "1.5rem",
        }}
      >
        <div style={{ maxWidth: "28rem", textAlign: "center" }}>
          <h1 style={{ fontSize: "1.875rem", marginBottom: "1rem" }}>
            {t.notFoundTitle}
          </h1>
          <p style={{ marginBottom: "1.5rem", lineHeight: 1.5 }}>
            {t.notFoundDescription}
          </p>
          <div
            style={{
              display: "flex",
              gap: "0.75rem",
              justifyContent: "center",
              flexWrap: "wrap",
            }}
          >
            <a
              href={homeHref}
              style={{
                borderRadius: "0.5rem",
                padding: "0.6rem 1rem",
                background: "#3f6212",
                color: "white",
                textDecoration: "none",
              }}
            >
              {t.notFoundBackSearch}
            </a>
            <a
              href={homeHref}
              style={{
                borderRadius: "0.5rem",
                padding: "0.6rem 1rem",
                border: "1px solid #d6d3d1",
                color: "inherit",
                textDecoration: "none",
              }}
            >
              {t.notFoundBackHome}
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
