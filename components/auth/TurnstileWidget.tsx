"use client";

import Script from "next/script";
import { useEffect, useLayoutEffect, useRef } from "react";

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
  // Script onLoad can fire after a sign-in → sign-up switch. Read the latest
  // widget options so that late load does not keep the sign-in hidden challenge.
  const siteKeyRef = useRef(siteKey);
  const languageRef = useRef(language);
  const appearanceRef = useRef(appearance);
  const renderLockRef = useRef(false);
  const renderQueuedRef = useRef(false);

  useLayoutEffect(() => {
    siteKeyRef.current = siteKey;
    languageRef.current = language;
    appearanceRef.current = appearance;
    onTokenRef.current = onToken;
    onErrorRef.current = onError;
  }, [siteKey, language, appearance, onToken, onError]);

  const renderWidget = () => {
    const container = containerRef.current;
    const api = window.turnstile;
    if (!container || !api) return;

    // Script onLoad and the appearance effect can both ask to render. Queue the
    // second call so Turnstile does not reject a duplicate container render.
    if (renderLockRef.current) {
      renderQueuedRef.current = true;
      return;
    }
    renderLockRef.current = true;

    try {
      if (widgetIdRef.current) {
        api.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }

      widgetIdRef.current = api.render(container, {
        sitekey: siteKeyRef.current,
        language: languageRef.current,
        appearance: appearanceRef.current,
        callback: (token) => onTokenRef.current(token),
        "error-callback": () => {
          onTokenRef.current(null);
          onErrorRef.current();
        },
        "expired-callback": () => onTokenRef.current(null),
      });
    } finally {
      renderLockRef.current = false;
      if (renderQueuedRef.current) {
        renderQueuedRef.current = false;
        renderWidget();
      }
    }
  };

  const renderWidgetRef = useRef(renderWidget);
  useLayoutEffect(() => {
    renderWidgetRef.current = renderWidget;
  });

  useEffect(() => {
    renderWidget();
    return () => {
      const api = window.turnstile;
      if (api && widgetIdRef.current) {
        api.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
    // Re-render when the site key, locale, appearance, or reset nonce changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, language, resetNonce, appearance]);

  return (
    <div className="flex justify-center">
      <Script
        src={TURNSTILE_SCRIPT_SRC}
        strategy="afterInteractive"
        onLoad={() => renderWidgetRef.current()}
        onError={() => {
          onTokenRef.current(null);
          onErrorRef.current();
        }}
      />
      <div ref={containerRef} />
    </div>
  );
}
