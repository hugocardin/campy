"use client";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MESSAGE_BODY_MAX } from "@/lib/messaging";
import { useTranslations } from "next-intl";
import { useState, useTransition, type FormEvent } from "react";

type Props = {
  submitLabel: string;
  pendingLabel: string;
  placeholder?: string;
  disabled?: boolean;
  onSubmit: (body: string) => Promise<{ ok: true } | { ok: false; error: string }>;
};

export default function MessageComposer({
  submitLabel,
  pendingLabel,
  placeholder,
  disabled = false,
  onSubmit,
}: Props) {
  const t = useTranslations("messaging");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await onSubmit(body);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setBody("");
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="message-body">{t("composerLabel")}</Label>
        <Textarea
          id="message-body"
          name="body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={MESSAGE_BODY_MAX}
          rows={4}
          required
          disabled={disabled || pending}
          placeholder={placeholder ?? t("composerPlaceholder")}
          className="min-h-24 resize-y"
        />
        <p className="text-xs text-muted-foreground">
          {t("composerHint", { max: MESSAGE_BODY_MAX })}
        </p>
      </div>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={disabled || pending || body.trim() === ""}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
