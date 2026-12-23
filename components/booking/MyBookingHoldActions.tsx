"use client";

import BookingHoldCountdown from "@/components/booking/BookingHoldCountdown";
import { Button } from "@/components/ui/button";
import { Link, useRouter } from "@/i18n/navigation";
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
  const router = useRouter();
  const [nowMs, setNowMs] = useState<number | null>(null);
  const clockAnchorRef = useRef<{ serverMs: number; clientMs: number } | null>(
    null,
  );
  const refreshedRef = useRef(false);

  useEffect(() => {
    clockAnchorRef.current = { serverMs: serverNowMs, clientMs: Date.now() };
    refreshedRef.current = false;
    let timer: number | undefined;

    const currentNow = () => {
      const anchor = clockAnchorRef.current;
      return anchor
        ? anchor.serverMs + (Date.now() - anchor.clientMs)
        : Date.now();
    };

    const tick = () => {
      const nextNow = currentNow();
      setNowMs(nextNow);
      if (holdRemainingMs(holdExpiresAt, nextNow) === 0) {
        if (timer != null) window.clearInterval(timer);
        if (!refreshedRef.current) {
          refreshedRef.current = true;
          router.refresh();
        }
      }
    };

    tick();
    if (holdRemainingMs(holdExpiresAt, currentNow()) !== 0) {
      timer = window.setInterval(tick, 1000);
    }
    return () => {
      if (timer != null) window.clearInterval(timer);
    };
  }, [serverNowMs, holdExpiresAt, router]);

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
