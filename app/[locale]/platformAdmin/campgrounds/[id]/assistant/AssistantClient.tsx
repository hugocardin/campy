"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  previewCanApply,
  type BulkPreview,
} from "@/lib/park-ops-assistant/apply-gate";
import {
  AVAILABILITY_FIELDS,
  PRICING_FIELDS,
  suggestMapping,
  validateColumnMapping,
  type CsvKind,
} from "@/lib/park-ops-assistant/csv";
import {
  PARK_OPS_CSV_MAX_BYTES,
  PARK_OPS_CSV_MAX_ROWS,
} from "@/lib/park-ops-assistant/limits";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

type Props = {
  campgroundId: string;
  locale: string;
};

type PreviewState = {
  kind: CsvKind;
  rows: unknown[];
  preview: BulkPreview & {
    changes?: Record<string, unknown>[];
  };
};

type InspectState = {
  headers: string[];
  sampleRows: string[][];
  rowCount: number;
  suggestedKind: CsvKind;
};

function latestPreview(messages: { parts: { type: string; output?: unknown }[] }[]): PreviewState | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const parts = messages[i].parts;
    for (let j = parts.length - 1; j >= 0; j -= 1) {
      const part = parts[j];
      if (!part.type.startsWith("tool-")) continue;
      const output = part.output as PreviewState | undefined;
      if (output && output.preview && Array.isArray(output.rows) && output.kind) {
        return output;
      }
    }
  }
  return null;
}

function chatErrorKey(code: string): "xaiUnconfigured" | "dailyCap" | "capCheckFailed" | "chatFailed" {
  if (code.includes("xai_unconfigured")) return "xaiUnconfigured";
  if (code.includes("daily_cap")) return "dailyCap";
  if (code.includes("cap_check_failed")) return "capCheckFailed";
  return "chatFailed";
}

export default function AssistantClient({ campgroundId, locale }: Props) {
  const t = useTranslations("campgrounds.assistant");
  const [input, setInput] = useState("");
  const [csvFilename, setCsvFilename] = useState("");
  const [csvText, setCsvText] = useState("");
  const [inspect, setInspect] = useState<InspectState | null>(null);
  const [kind, setKind] = useState<CsvKind>("pricing");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mappingConfirmed, setMappingConfirmed] = useState(false);
  const [csvPreview, setCsvPreview] = useState<PreviewState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dismissedPreviewKey, setDismissedPreviewKey] = useState<string | null>(null);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/park-ops/assistant/chat",
        body: {
          campgroundId,
          locale,
          csvFilename,
          csvText,
          kind,
          mapping,
          mappingConfirmed,
        },
        fetch: async (input, init) => {
          const response = await fetch(input, init);
          if (!response.ok) {
            const payload = (await response.clone().json().catch(() => null)) as
              | { code?: string }
              | null;
            throw new Error(payload?.code ?? "chat_failed");
          }
          return response;
        },
      }),
    [campgroundId, locale, csvFilename, csvText, kind, mapping, mappingConfirmed],
  );

  const { messages, sendMessage, status, error } = useChat({ transport });
  const chatPreview = latestPreview(messages);
  const candidatePreview = csvPreview ?? chatPreview;
  const candidateKey = candidatePreview ? JSON.stringify(candidatePreview) : null;
  const preview =
    candidatePreview && candidateKey !== dismissedPreviewKey ? candidatePreview : null;
  const fields = kind === "pricing" ? PRICING_FIELDS : AVAILABILITY_FIELDS;

  async function onFile(file: File | undefined) {
    setNotice(null);
    setCsvPreview(null);
    setDismissedPreviewKey(null);
    setMappingConfirmed(false);
    if (!file) return;
    if (file.size > PARK_OPS_CSV_MAX_BYTES) {
      setNotice(t("csvTooLarge", { maxKb: Math.round(PARK_OPS_CSV_MAX_BYTES / 1024) }));
      return;
    }
    const text = await file.text();
    const response = await fetch("/api/park-ops/assistant/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ campgroundId, filename: file.name, text }),
    });
    const payload = (await response.json()) as InspectState & {
      ok?: boolean;
      reason?: string;
      suggestedMapping?: Record<string, string>;
    };
    if (!response.ok || payload.ok === false) {
      setInspect(null);
      setCsvFilename("");
      setCsvText("");
      setNotice(t(`csvError.${payload.reason ?? "invalid_csv"}`));
      return;
    }
    setCsvFilename(file.name);
    setCsvText(text);
    setInspect(payload);
    setKind(payload.suggestedKind);
    setMapping(payload.suggestedMapping ?? {});
  }

  async function previewCsv() {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/park-ops/assistant/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          campgroundId,
          source: "csv",
          kind,
          csvText,
          mapping,
          mappingConfirmed,
        }),
      });
      const payload = (await response.json()) as PreviewState & {
        ok?: boolean;
        code?: string;
      };
      if (!response.ok || !payload.preview) {
        setCsvPreview(null);
        setNotice(
          payload.code === "mapping_unconfirmed" ? t("mappingNeeded") : t("previewFailed"),
        );
        return;
      }
      setDismissedPreviewKey(null);
      setCsvPreview({
        kind: payload.kind,
        rows: payload.rows,
        preview: payload.preview,
      });
    } finally {
      setBusy(false);
    }
  }

  async function applyPreview() {
    if (!preview || !previewCanApply(preview.preview)) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/park-ops/assistant/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          campgroundId,
          kind: preview.kind,
          rows: preview.rows,
        }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        code?: string;
        preview?: BulkPreview;
      };
      if (response.status === 409) {
        setNotice(t("applyBlocked"));
        if (payload.preview) {
          setCsvPreview({
            kind: preview.kind,
            rows: preview.rows,
            preview: payload.preview,
          });
        }
        return;
      }
      if (!response.ok || !payload.ok) {
        setNotice(t("applyFailed"));
        return;
      }
      setNotice(t("applied"));
      setDismissedPreviewKey(JSON.stringify(preview));
      setCsvPreview(null);
    } finally {
      setBusy(false);
    }
  }

  const chatErrorCode =
    error && "message" in error ? String(error.message) : "";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("hint")}</p>
          <p className="text-sm text-muted-foreground">
            {t("csvLimits", {
              maxKb: Math.round(PARK_OPS_CSV_MAX_BYTES / 1024),
              maxRows: PARK_OPS_CSV_MAX_ROWS,
            })}
          </p>
          <div className="space-y-2">
            <Label htmlFor="assistant-csv">{t("csvLabel")}</Label>
            <Input
              id="assistant-csv"
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => void onFile(event.target.files?.[0])}
            />
          </div>

          {inspect ? (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <p className="text-sm font-medium">
                {t("csvSummary", { rows: inspect.rowCount })}
              </p>
              <p className="text-sm text-muted-foreground">
                {t("headers")}: {inspect.headers.join(", ")}
              </p>
              <div className="overflow-x-auto text-sm">
                <table className="w-full">
                  <thead>
                    <tr>
                      {inspect.headers.map((header) => (
                        <th key={header} className="px-2 py-1 text-left">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {inspect.sampleRows.map((row, index) => (
                      <tr key={index}>
                        {inspect.headers.map((header, cellIndex) => (
                          <td key={header} className="px-2 py-1">
                            {row[cellIndex] ?? ""}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant={kind === "pricing" ? "default" : "outline"}
                  onClick={() => {
                    setKind("pricing");
                    setMapping(suggestMapping(inspect.headers, "pricing"));
                    setMappingConfirmed(false);
                    setCsvPreview(null);
                  }}
                >
                  {t("kindPricing")}
                </Button>
                <Button
                  type="button"
                  variant={kind === "availability" ? "default" : "outline"}
                  onClick={() => {
                    setKind("availability");
                    setMapping(suggestMapping(inspect.headers, "availability"));
                    setMappingConfirmed(false);
                    setCsvPreview(null);
                  }}
                >
                  {t("kindAvailability")}
                </Button>
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                {fields.map((field) => (
                  <label key={field} className="space-y-1 text-sm">
                    <span>{t(`field.${field}`)}</span>
                    <select
                      className="w-full rounded-md border border-input bg-background px-2 py-2"
                      value={mapping[field] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        setMapping((current) => {
                          const next = { ...current };
                          if (!value) delete next[field];
                          else next[field] = value;
                          return next;
                        });
                        setMappingConfirmed(false);
                        setCsvPreview(null);
                      }}
                    >
                      <option value="">{t("unmapped")}</option>
                      {inspect.headers.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    const issue = validateColumnMapping(kind, inspect.headers, mapping);
                    if (issue) {
                      setMappingConfirmed(false);
                      setNotice(t("mappingInvalid"));
                      return;
                    }
                    setNotice(null);
                    setMappingConfirmed(true);
                  }}
                >
                  {t("confirmMapping")}
                </Button>
                <Button
                  type="button"
                  disabled={!mappingConfirmed || busy}
                  onClick={() => void previewCsv()}
                >
                  {t("previewCsv")}
                </Button>
              </div>
              {mappingConfirmed ? (
                <p className="text-sm text-muted-foreground">{t("mappingConfirmed")}</p>
              ) : (
                <p className="text-sm text-muted-foreground">{t("mappingNeeded")}</p>
              )}
            </div>
          ) : null}

          <div className="space-y-3" data-slot="assistant-chat">
            {messages.map((message) => (
              <div key={message.id} className="rounded-lg bg-secondary/40 p-3 text-sm">
                <p className="mb-1 font-medium">
                  {message.role === "user" ? t("you") : t("assistant")}
                </p>
                {message.parts.map((part, index) =>
                  part.type === "text" ? <p key={index}>{part.text}</p> : null,
                )}
              </div>
            ))}
            {chatErrorCode ? (
              <p className="text-sm text-destructive">{t(chatErrorKey(chatErrorCode))}</p>
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const text = input.trim();
                if (!text) return;
                setDismissedPreviewKey(null);
                void sendMessage({ text });
                setInput("");
              }}
            >
              <Input
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder={t("placeholder")}
                disabled={status !== "ready"}
              />
              <Button type="submit" disabled={status !== "ready"}>
                {t("send")}
              </Button>
            </form>
          </div>
        </CardContent>
      </Card>

      {preview ? (
        <Card data-slot="assistant-preview">
          <CardHeader>
            <CardTitle>{t("previewTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <ul className="space-y-2 text-sm">
              {(preview.preview.changes ?? []).map((change, index) => (
                <li key={index} className="rounded-md border border-border p-2">
                  <pre className="whitespace-pre-wrap">
                    {JSON.stringify(change, null, 2)}
                  </pre>
                </li>
              ))}
            </ul>
            {(preview.preview.conflicts?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{t("conflicts")}</p>
                <pre className="whitespace-pre-wrap text-sm">
                  {JSON.stringify(preview.preview.conflicts, null, 2)}
                </pre>
              </div>
            ) : null}
            {(preview.preview.invalid?.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{t("invalidRows")}</p>
                <pre className="whitespace-pre-wrap text-sm">
                  {JSON.stringify(preview.preview.invalid, null, 2)}
                </pre>
              </div>
            ) : null}
            <Button
              type="button"
              disabled={!previewCanApply(preview.preview) || busy}
              onClick={() => void applyPreview()}
            >
              {t("apply")}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {notice ? <p className="text-sm">{notice}</p> : null}
    </div>
  );
}
