import "server-only";

import {
  isOwnerPlanCode,
  parsePlanFeeCurrency,
  type OwnerPlanCode,
  type PlanFeeCurrency,
} from "@/lib/owner-plans";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type OwnerPlanFeeRow = {
  planCode: OwnerPlanCode;
  currency: PlanFeeCurrency;
  monthlyFee: number;
  commissionPercent: number;
  minimumFee: number;
  isPlaceholder: boolean;
};

export type DepositRefundRuleRow = {
  country: string;
  graceHours: number;
  minDaysBeforeStay: number;
};

export type OwnerPlanSettings = {
  fees: OwnerPlanFeeRow[];
  refundRules: DepositRefundRuleRow[];
};

export async function getOwnerPlanSettings(): Promise<
  ActionResult<OwnerPlanSettings>
> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) return auth;

  try {
    const supabase = await createClient();
    const feesResult = await handleDbResponse(
      supabase
        .from("owner_plan_fees")
        .select(
          "plan_code, currency, monthly_fee, commission_percent, minimum_fee, is_placeholder",
        )
        .order("plan_code")
        .order("currency"),
    );
    if (!feesResult.success) return feesResult;

    const rulesResult = await handleDbResponse(
      supabase
        .from("deposit_refund_rules")
        .select("country, grace_hours, min_days_before_stay")
        .order("country"),
    );
    if (!rulesResult.success) return rulesResult;

    const fees: OwnerPlanFeeRow[] = [];
    for (const raw of feesResult.data as Record<string, unknown>[]) {
      if (!isOwnerPlanCode(raw.plan_code)) continue;
      const currency = parsePlanFeeCurrency(raw.currency);
      if (!currency) continue;
      fees.push({
        planCode: raw.plan_code,
        currency,
        monthlyFee: Number(raw.monthly_fee) || 0,
        commissionPercent: Number(raw.commission_percent) || 0,
        minimumFee: Number(raw.minimum_fee) || 0,
        isPlaceholder: raw.is_placeholder === true,
      });
    }

    const refundRules: DepositRefundRuleRow[] = [];
    for (const raw of rulesResult.data as Record<string, unknown>[]) {
      if (typeof raw.country !== "string") continue;
      refundRules.push({
        country: raw.country,
        graceHours: Number(raw.grace_hours) || 0,
        minDaysBeforeStay: Number(raw.min_days_before_stay) || 0,
      });
    }

    return resultSuccess({ fees, refundRules });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
