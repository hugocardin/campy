-- #99 review: atomic confirmation-email outcome recording + tighter retry index.
-- Idempotent.

BEGIN;

COMMENT ON COLUMN public.bookings.confirmation_email_last_error IS
  '#93: last confirmation-email failure / skip reason (e.g. resend_not_configured, resend_failed, no_email). Cleared by record_confirmation_email_outcome(success) / Edge Function on successful send. Server-owned.';

CREATE OR REPLACE FUNCTION public.record_confirmation_email_outcome(
  p_booking_id uuid,
  p_mode text,
  p_error text DEFAULT NULL,
  p_max_attempts integer DEFAULT 8
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_max integer := GREATEST(COALESCE(p_max_attempts, 8), 0);
  v_error text := NULLIF(btrim(COALESCE(p_error, '')), '');
BEGIN
  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'record_confirmation_email_outcome: booking id required'
      USING ERRCODE = '22023';
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('success', 'soft', 'counted', 'terminal') THEN
    RAISE EXCEPTION 'record_confirmation_email_outcome: invalid mode %', p_mode
      USING ERRCODE = '22023';
  END IF;

  IF p_mode = 'success' THEN
    -- Clear last_error even after Edge Function stamped sent_at.
    UPDATE public.bookings
    SET
      confirmation_email_last_error = NULL,
      confirmation_email_last_attempt_at = v_now
    WHERE id = p_booking_id;
    RETURN;
  END IF;

  IF p_mode = 'soft' THEN
    UPDATE public.bookings
    SET
      confirmation_email_last_error = COALESCE(v_error, 'unknown'),
      confirmation_email_last_attempt_at = v_now
    WHERE id = p_booking_id
      AND confirmation_email_sent_at IS NULL;
    RETURN;
  END IF;

  IF p_mode = 'terminal' THEN
    UPDATE public.bookings
    SET
      confirmation_email_last_error = COALESCE(v_error, 'unknown'),
      confirmation_email_last_attempt_at = v_now,
      confirmation_email_attempt_count = v_max
    WHERE id = p_booking_id
      AND confirmation_email_sent_at IS NULL;
    RETURN;
  END IF;

  -- counted: atomic increment (overlapping writers cannot drop a failure).
  UPDATE public.bookings
  SET
    confirmation_email_last_error = COALESCE(v_error, 'unknown'),
    confirmation_email_last_attempt_at = v_now,
    confirmation_email_attempt_count = LEAST(
      confirmation_email_attempt_count + 1,
      v_max
    )
  WHERE id = p_booking_id
    AND confirmation_email_sent_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_confirmation_email_outcome(uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_confirmation_email_outcome(uuid, text, text, integer) FROM anon;
REVOKE ALL ON FUNCTION public.record_confirmation_email_outcome(uuid, text, text, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.record_confirmation_email_outcome(uuid, text, text, integer) TO service_role;

COMMENT ON FUNCTION public.record_confirmation_email_outcome(uuid, text, text, integer) IS
  '#93/#99: service_role-only. Modes: success (clear last_error even if sent_at set), soft (no attempt burn), counted (atomic +1), terminal (set attempt_count to max).';

DROP INDEX IF EXISTS public.bookings_confirmation_email_unsent_idx;

CREATE INDEX IF NOT EXISTS bookings_confirmation_email_retry_idx
  ON public.bookings (
    status_id,
    confirmation_email_last_attempt_at ASC NULLS FIRST,
    updated_at DESC
  )
  WHERE confirmation_email_sent_at IS NULL;

COMMIT;
