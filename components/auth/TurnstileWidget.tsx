"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      language?: string;
      appearance?: "always" | "execute" | "interaction-only";
      callback?: (token: string) => void;
      "error-callback"?: () => void;
      "expired-callback"?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileWidgetProps = {
  siteKey: string;
  language: string;
  resetNonce: number;
  /** Managed/low-friction on sign-in; default visible challenge on sign-up. */
  appearance?: "always" | "execute" | "interaction-only";
  onToken: (token: string | null) => void;
  onError: () => void;
};

export function TurnstileWidget({
  siteKey,
  language,
  resetNonce,
  appearance = "always",
  onToken,
  onError,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onTokenRef.current = onToken;
    onErrorRef.current = onError;
  }, [onToken, onError]);

  const renderWidget = () => {
    const container = containerRef.current;
    const api = window.turnstile;
    if (!container || !api) return;

    if (widgetIdRef.current) {
      api.remove(widgetIdRef.current);
      widgetIdRef.current = null;
    }

    widgetIdRef.current = api.render(container, {
      sitekey: siteKey,
      language,
      appearance,
      callback: (token) => onTokenRef.current(token),
      "error-callback": () => {
        onTokenRef.current(null);
        onErrorRef.current();
      },
      "expired-callback": () => onTokenRef.current(null),
    });
  };

  useEffect(() => {
    renderWidget();
    return () => {
      const api = window.turnstile;
      if (api && widgetIdRef.current) {
        api.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
    // Re-render when the site key, locale, or reset nonce changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, language, resetNonce, appearance]);

  return (
    <div className="flex justify-center">
      <Script
        src={TURNSTILE_SCRIPT_SRC}
        strategy="afterInteractive"
        onLoad={renderWidget}
        onError={() => {
          onTokenRef.current(null);
          onErrorRef.current();
        }}
      />
      <div ref={containerRef} />
    </div>
  );
}
