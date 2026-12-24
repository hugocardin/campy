"use client";

import Script from "next/script";
import { useEffect, useLayoutEffect, useRef } from "react";

import {
  createTurnstileWidgetController,
  type TurnstileAppearance,
  type TurnstileRenderApi,
  type TurnstileRenderOptions,
  type TurnstileWidgetController,
} from "@/lib/turnstile-widget";

declare global {
  interface Window {
    turnstile?: TurnstileRenderApi;
  }
}

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileWidgetProps = {
  siteKey: string;
  language: string;
  resetNonce: number;
  /** Managed/low-friction on sign-in; default visible challenge on sign-up. */
  appearance?: TurnstileAppearance;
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
  const onTokenRef = useRef(onToken);
  const onErrorRef = useRef(onError);
  const controllerRef = useRef<TurnstileWidgetController | null>(null);
  // Script onLoad can fire after a sign-in → sign-up switch. Read the latest
  // widget options so that late load does not keep the sign-in hidden challenge.
  const optionsRef = useRef<TurnstileRenderOptions>({
    siteKey,
    language,
    appearance,
    resetNonce,
  });

  useLayoutEffect(() => {
    optionsRef.current = { siteKey, language, appearance, resetNonce };
    onTokenRef.current = onToken;
    onErrorRef.current = onError;
  }, [siteKey, language, appearance, resetNonce, onToken, onError]);

  const getController = () => {
    if (!controllerRef.current) {
      controllerRef.current = createTurnstileWidgetController({
        getApi: () => window.turnstile,
        getContainer: () => containerRef.current,
        getOptions: () => optionsRef.current,
        onToken: (token) => onTokenRef.current(token),
        onError: () => onErrorRef.current(),
      });
    }
    return controllerRef.current;
  };

  useEffect(() => {
    const controller = getController();
    controller.render();
    return () => {
      controller.remove();
    };
    // Re-render when the site key, locale, appearance, or reset nonce changes.
  }, [siteKey, language, resetNonce, appearance]);

  return (
    <div className="flex justify-center">
      <Script
        src={TURNSTILE_SCRIPT_SRC}
        strategy="afterInteractive"
        onLoad={() => getController().render()}
        onError={() => {
          onTokenRef.current(null);
          onErrorRef.current();
        }}
      />
      <div ref={containerRef} />
    </div>
  );
}
