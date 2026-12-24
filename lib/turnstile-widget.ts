/**
 * Turnstile explicit-render controller.
 *
 * Script `onLoad` can run after the auth form has already switched from
 * sign-in (`interaction-only`) to sign-up (`always`). `render` reads options
 * at call time so that late load uses the current appearance.
 */

export type TurnstileAppearance = "always" | "execute" | "interaction-only";

export type TurnstileRenderOptions = {
  siteKey: string;
  language: string;
  appearance: TurnstileAppearance;
  resetNonce: number;
};

export type TurnstileRenderApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      language?: string;
      appearance?: TurnstileAppearance;
      callback?: (token: string) => void;
      "error-callback"?: () => void;
      "expired-callback"?: () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
};

export type TurnstileWidgetController = {
  render: () => void;
  remove: () => void;
};

function sameOptions(
  left: TurnstileRenderOptions,
  right: TurnstileRenderOptions,
): boolean {
  return (
    left.siteKey === right.siteKey &&
    left.language === right.language &&
    left.appearance === right.appearance &&
    left.resetNonce === right.resetNonce
  );
}

export function createTurnstileWidgetController(input: {
  getApi: () => TurnstileRenderApi | undefined;
  getContainer: () => HTMLElement | null;
  getOptions: () => TurnstileRenderOptions;
  onToken: (token: string | null) => void;
  onError: () => void;
}): TurnstileWidgetController {
  let widgetId: string | null = null;
  let renderedOptions: TurnstileRenderOptions | null = null;

  function remove() {
    const api = input.getApi();
    if (api && widgetId) {
      api.remove(widgetId);
    }
    widgetId = null;
    renderedOptions = null;
  }

  function render() {
    const api = input.getApi();
    const container = input.getContainer();
    if (!api || !container) return;

    const options = input.getOptions();
    if (widgetId && renderedOptions && sameOptions(renderedOptions, options)) {
      return;
    }

    if (widgetId) {
      api.remove(widgetId);
      widgetId = null;
      renderedOptions = null;
    }

    const rendered = { ...options };
    widgetId = api.render(container, {
      sitekey: rendered.siteKey,
      language: rendered.language,
      appearance: rendered.appearance,
      callback: (token) => input.onToken(token),
      "error-callback": () => {
        input.onToken(null);
        input.onError();
      },
      "expired-callback": () => input.onToken(null),
    });
    renderedOptions = rendered;
  }

  return { render, remove };
}
