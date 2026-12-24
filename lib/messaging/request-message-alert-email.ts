import {
  MESSAGE_ALERT_FUNCTION,
  buildMessageAlertInvokeBody,
} from "@/lib/messaging/message-alert-email";
import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from "@supabase/supabase-js";

export type RequestMessageAlertEmailResult =
  | { ok: true; skipped?: string; messageId: string; sent?: number }
  | {
      ok: false;
      error: string;
      status?: number;
      retryable?: boolean;
      messageId: string;
    };

type FunctionsInvokeResult = {
  data: unknown;
  error: { message?: string; context?: unknown; name?: string } | null;
};

export type MessageAlertInvoker = (input: {
  messageId: string;
  locale?: string | null;
}) => Promise<FunctionsInvokeResult>;

async function defaultInvoke(input: {
  messageId: string;
  locale?: string | null;
}): Promise<FunctionsInvokeResult> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  const admin = getSupabaseAdmin();
  const invokeSecret =
    process.env.BOOKING_CONFIRMATION_INVOKE_SECRET?.trim() || "";
  return admin.functions.invoke(MESSAGE_ALERT_FUNCTION, {
    body: buildMessageAlertInvokeBody(input),
    headers: invokeSecret
      ? { "x-campy-booking-email-secret": invokeSecret }
      : undefined,
  });
}

function defaultRetryableForStatus(status: number | undefined): boolean {
  if (status == null) return true;
  if (status >= 500 || status === 429) return true;
  return false;
}

async function readFunctionsHttpErrorBody(error: unknown): Promise<{
  errorName: string;
  retryable: boolean;
  status?: number;
} | null> {
  if (!(error instanceof FunctionsHttpError)) return null;
  const response = error.context as Response | undefined;
  const status =
    response && typeof response.status === "number"
      ? response.status
      : undefined;
  let body: Record<string, unknown> | null = null;
  if (response && typeof response.json === "function") {
    body = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
  }
  const errorName =
    typeof body?.error === "string"
      ? body.error
      : error.message || "functions_http_error";
  const retryable =
    typeof body?.retryable === "boolean"
      ? body.retryable
      : defaultRetryableForStatus(status);
  return { errorName, retryable, status };
}

/**
 * Ask the Edge Function to email the other party after a message is posted.
 * Never throws — callers must not fail the message on email errors.
 */
export async function requestMessageAlertEmail(input: {
  messageId: string;
  locale?: string | null;
  invoke?: MessageAlertInvoker;
}): Promise<RequestMessageAlertEmailResult> {
  const invoke = input.invoke ?? defaultInvoke;
  try {
    const { data, error } = await invoke({
      messageId: input.messageId,
      locale: input.locale,
    });

    if (error) {
      const fromHttp = await readFunctionsHttpErrorBody(error);
      if (fromHttp) {
        console.error("[messaging] message alert function HTTP error", {
          messageId: input.messageId,
          error: fromHttp.errorName,
          status: fromHttp.status,
        });
        return {
          ok: false,
          error: fromHttp.errorName,
          retryable: fromHttp.retryable,
          messageId: input.messageId,
          ...(fromHttp.status != null ? { status: fromHttp.status } : {}),
        };
      }

      const retryable =
        error instanceof FunctionsFetchError ||
        error instanceof FunctionsRelayError ||
        error.name === "FunctionsFetchError" ||
        error.name === "FunctionsRelayError";
      console.error("[messaging] message alert invoke error", {
        messageId: input.messageId,
        message: error.message,
        name: error.name,
      });
      return {
        ok: false,
        error: error.message ?? "invoke_failed",
        retryable,
        messageId: input.messageId,
      };
    }

    const payload =
      typeof data === "object" && data !== null
        ? (data as Record<string, unknown>)
        : null;

    if (payload?.ok === true) {
      const skipped =
        typeof payload.skipped === "string" ? payload.skipped : undefined;
      return {
        ok: true,
        messageId: input.messageId,
        ...(skipped ? { skipped } : {}),
        ...(typeof payload.sent === "number" && Number.isFinite(payload.sent)
          ? { sent: payload.sent }
          : {}),
      };
    }

    const errName =
      typeof payload?.error === "string" ? payload.error : "unknown";
    console.error("[messaging] message alert function returned error", {
      messageId: input.messageId,
      error: errName,
    });
    return {
      ok: false,
      error: errName,
      retryable:
        typeof payload?.retryable === "boolean" ? payload.retryable : true,
      messageId: input.messageId,
    };
  } catch (err) {
    console.error("[messaging] message alert unexpected failure", {
      messageId: input.messageId,
      err,
    });
    return {
      ok: false,
      error: err instanceof Error ? err.message : "unexpected",
      retryable: true,
      messageId: input.messageId,
    };
  }
}
