import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createTurnstileWidgetController,
  type TurnstileAppearance,
  type TurnstileRenderApi,
  type TurnstileRenderOptions,
} from "./turnstile-widget";

type RenderCall = {
  appearance: TurnstileAppearance | undefined;
  language: string | undefined;
  sitekey: string;
};

function createMockApi() {
  const renders: RenderCall[] = [];
  const removed: string[] = [];
  let nextId = 1;
  const api: TurnstileRenderApi = {
    render(_container, options) {
      renders.push({
        appearance: options.appearance,
        language: options.language,
        sitekey: options.sitekey,
      });
      const id = `widget-${nextId}`;
      nextId += 1;
      return id;
    },
    remove(widgetId) {
      removed.push(widgetId);
    },
  };
  return { api, renders, removed };
}

function baseOptions(
  appearance: TurnstileAppearance,
): TurnstileRenderOptions {
  return {
    siteKey: "site-key",
    language: "en",
    appearance,
    resetNonce: 0,
  };
}

describe("createTurnstileWidgetController", () => {
  it("renders the latest appearance when script load happens after a sign-up switch", () => {
    const { api, renders } = createMockApi();
    let apiReady = false;
    let options = baseOptions("interaction-only");
    const container = {} as HTMLElement;
    const controller = createTurnstileWidgetController({
      getApi: () => (apiReady ? api : undefined),
      getContainer: () => container,
      getOptions: () => options,
      onToken: () => {},
      onError: () => {},
    });

    controller.render();
    assert.equal(renders.length, 0);

    options = baseOptions("always");
    apiReady = true;
    controller.render();

    assert.deepEqual(renders, [
      { appearance: "always", language: "en", sitekey: "site-key" },
    ]);
  });

  it("does not remove and redraw a widget that already matches the current options", () => {
    const { api, renders, removed } = createMockApi();
    const options = baseOptions("always");
    const controller = createTurnstileWidgetController({
      getApi: () => api,
      getContainer: () => ({}) as HTMLElement,
      getOptions: () => options,
      onToken: () => {},
      onError: () => {},
    });

    controller.render();
    controller.render();

    assert.equal(renders.length, 1);
    assert.deepEqual(removed, []);
  });

  it("redraws with the visible challenge when appearance changes after the first render", () => {
    const { api, renders, removed } = createMockApi();
    let options = baseOptions("interaction-only");
    const controller = createTurnstileWidgetController({
      getApi: () => api,
      getContainer: () => ({}) as HTMLElement,
      getOptions: () => options,
      onToken: () => {},
      onError: () => {},
    });

    controller.render();
    options = baseOptions("always");
    controller.render();

    assert.deepEqual(
      renders.map((call) => call.appearance),
      ["interaction-only", "always"],
    );
    assert.deepEqual(removed, ["widget-1"]);
  });

  it("redraws when the reset nonce changes", () => {
    const { api, renders, removed } = createMockApi();
    let options = baseOptions("always");
    const controller = createTurnstileWidgetController({
      getApi: () => api,
      getContainer: () => ({}) as HTMLElement,
      getOptions: () => options,
      onToken: () => {},
      onError: () => {},
    });

    controller.render();
    options = { ...options, resetNonce: 1 };
    controller.render();

    assert.equal(renders.length, 2);
    assert.deepEqual(removed, ["widget-1"]);
  });
});
