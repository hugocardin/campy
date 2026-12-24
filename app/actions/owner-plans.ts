"use server";

import {
  ActionResult,
  CommonErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import {
  isOwnerPlanCode,
  parseMoneyInput,
  parseNonNegInt,
  parsePercentInput,
  parsePlanFeeCurrency,
  type OwnerPlanCode,
  type PlanFeeCurrency,
} from "@/lib/owner-plans";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export async function updateOwnerPlanFeeAction(input: {
  planCode: string;
  currency: string;
  monthlyFee: string;
  commissionPercent: string;
  minimumFee: string;
}): Promise<ActionResult<{ planCode: OwnerPlanCode; currency: PlanFeeCurrency }>> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) return auth;

  try {
    if (!isOwnerPlanCode(input.planCode)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "plan_code",
      });
    }
    const currency = parsePlanFeeCurrency(input.currency);
    if (!currency) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "currency",
      });
    }
    const monthlyFee = parseMoneyInput(input.monthlyFee);
    const commissionPercent = parsePercentInput(input.commissionPercent);
    const minimumFee = parseMoneyInput(input.minimumFee);
    if (monthlyFee == null || commissionPercent == null || minimumFee == null) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "plan_fee",
      });
    }
    if (commissionPercent === 0 && minimumFee !== 0) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "minimum_fee",
        reason: "zero_rate_requires_zero_minimum",
      });
    }

    const supabase = await createClient();
    const { data, error } = await supabase
      .from("owner_plan_fees")
      .update({
        monthly_fee: monthlyFee,
        commission_percent: commissionPercent,
        minimum_fee: minimumFee,
        is_placeholder: false,
        updated_at: new Date().toISOString(),
      })
      .eq("plan_code", input.planCode)
      .eq("currency", currency)
      .select("plan_code, currency")
      .maybeSingle();
    if (error) return mapPostgrestError(error);
    if (!data) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "plan_fee",
      });
    }

    revalidateLocalizedPath(routes.platformAdmin.ownerPlans());
    return resultSuccess({ planCode: input.planCode, currency });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function updateDepositRefundRuleAction(input: {
  country: string;
  graceHours: string;
  minDaysBeforeStay: string;
}): Promise<ActionResult<{ country: string }>> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) return auth;

  try {
    const country = input.country.trim().toUpperCase();
    if (country !== "CA" && country !== "US" && country !== "MX") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "country",
      });
    }
    const graceHours = parseNonNegInt(input.graceHours, 8760);
    const minDays = parseNonNegInt(input.minDaysBeforeStay, 365);
    if (graceHours == null || minDays == null) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "refund_rule",
      });
    }

    const supabase = await createClient();
    const { data, error } = await supabase
      .from("deposit_refund_rules")
      .update({
        grace_hours: graceHours,
        min_days_before_stay: minDays,
        updated_at: new Date().toISOString(),
      })
      .eq("country", country)
      .select("country")
      .maybeSingle();
    if (error) return mapPostgrestError(error);
    if (!data) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "refund_rule",
      });
    }

    revalidateLocalizedPath(routes.platformAdmin.ownerPlans());
    return resultSuccess({ country });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
