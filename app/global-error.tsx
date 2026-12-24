"use client";

import { useEffect, useSyncExternalStore } from "react";

const COPY = {
  en: {
    title: "Something went wrong",
    description: "Campy hit an unexpected error. Try again, or go back to search.",
    retry: "Try again",
    home: "Back to search",
  },
  fr: {
    title: "Une erreur s'est produite",
    description:
      "Campy a rencontré une erreur inattendue. Réessayez, ou revenez à la recherche.",
    retry: "Réessayer",
    home: "Retour à la recherche",
  },
  es: {
    title: "Algo salió mal",
    description:
      "Campy encontró un error inesperado. Inténtelo de nuevo o vuelva a la búsqueda.",
    retry: "Intentar de nuevo",
    home: "Volver a la búsqueda",
  },
} as const;

type UiLocale = keyof typeof COPY;

function subscribeLocale() {
  return () => {};
}

function readClientLocale(): UiLocale {
  const path = window.location.pathname;
  if (path === "/fr" || path.startsWith("/fr/")) return "fr";
  if (path === "/es" || path.startsWith("/es/")) return "es";

  const lang = document.documentElement.lang?.toLowerCase() ?? "";
  if (lang.startsWith("fr")) return "fr";
  if (lang.startsWith("es")) return "es";

  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("NEXT_LOCALE="));
  const cookieLocale = cookie?.slice("NEXT_LOCALE=".length);
  if (cookieLocale === "fr" || cookieLocale === "es") return cookieLocale;

  const nav = navigator.language.toLowerCase();
  if (nav.startsWith("fr")) return "fr";
  if (nav.startsWith("es")) return "es";
  return "en";
}

function readServerLocale(): UiLocale {
  return "en";
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useSyncExternalStore(
    subscribeLocale,
    readClientLocale,
    readServerLocale,
  );
  const t = COPY[locale];

  useEffect(() => {
    console.error(error);
  }, [error]);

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
          <h1 style={{ fontSize: "1.875rem", marginBottom: "1rem" }}>{t.title}</h1>
          <p style={{ marginBottom: "1.5rem", lineHeight: 1.5 }}>{t.description}</p>
          <div
            style={{
              display: "flex",
              gap: "0.75rem",
              justifyContent: "center",
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              onClick={() => reset()}
              style={{
                border: 0,
                borderRadius: "0.5rem",
                padding: "0.6rem 1rem",
                background: "#3f6212",
                color: "white",
                cursor: "pointer",
              }}
            >
              {t.retry}
            </button>
            <a
              href={locale === "en" ? "/" : `/${locale}`}
              style={{
                borderRadius: "0.5rem",
                padding: "0.6rem 1rem",
                border: "1px solid #d6d3d1",
                color: "inherit",
                textDecoration: "none",
              }}
            >
              {t.home}
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
