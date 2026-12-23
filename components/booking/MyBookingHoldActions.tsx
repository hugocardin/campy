"use client";

import BookingHoldCountdown from "@/components/booking/BookingHoldCountdown";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import {
  holdRemainingMs,
  isHoldExpired,
} from "@/lib/bookings/hold-countdown";
import { useEffect, useRef, useState } from "react";

type Props = {
  holdExpiresAt: string;
  checkoutHref: string;
  serverNowMs: number;
  countdownLabel: string;
  remainingLabel: string;
  expiredLabel: string;
  checkoutCta: string;
};

export default function MyBookingHoldActions({
  holdExpiresAt,
  checkoutHref,
  serverNowMs,
  countdownLabel,
  remainingLabel,
  expiredLabel,
  checkoutCta,
}: Props) {
  const [nowMs, setNowMs] = useState<number | null>(null);
  const clockAnchorRef = useRef<{ serverMs: number; clientMs: number } | null>(
    null,
  );

  useEffect(() => {
    clockAnchorRef.current = { serverMs: serverNowMs, clientMs: Date.now() };
    const tick = () => {
      const anchor = clockAnchorRef.current;
      setNowMs(
        anchor ? anchor.serverMs + (Date.now() - anchor.clientMs) : Date.now(),
      );
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [serverNowMs, holdExpiresAt]);

  const remaining = holdRemainingMs(
    holdExpiresAt,
    nowMs == null ? serverNowMs : nowMs,
  );
  const expired =
    nowMs == null
      ? isHoldExpired(holdExpiresAt, serverNowMs)
      : isHoldExpired(holdExpiresAt, nowMs);

  return (
    <div className="space-y-3">
      <BookingHoldCountdown
        remainingMs={remaining}
        label={countdownLabel}
        remainingLabel={remainingLabel}
        expiredLabel={expiredLabel}
      />
      {expired ? null : (
        <Button asChild>
          <Link href={checkoutHref}>{checkoutCta}</Link>
        </Button>
      )}
    </div>
  );
}
