import type { DrivewayType } from "@/lib/driveway-type";
import type { ElectricityAmp } from "@/lib/electricity-amps";
import type { PricingRulesObject } from "@/lib/site-pricing-rules";

export interface SiteCreateUpdateInput {
  id: string | undefined;
  name: string;
  description: string;
  site_type_id: number;
  max_rig_length: number | undefined;
  price_per_night: number;
  min_stay_nights: number | undefined;
  /** Max party size (1..20). Always required on create and update. */
  max_guests: number;
  /**
   * Per-site pet cap (`0..10`). `null` = no site cap. `0` disallows pets.
   * Omit (`undefined`) on update to leave the column unchanged.
   */
  max_pets?: number | null;
  electricity_amps: ElectricityAmp[];
  driveway_type: DrivewayType | null;
  /**
   * Parsed jsonb object for `sites.pricing_rules`.
   * Omit (`undefined`) on update to leave the column unchanged.
   * Create should always send an object (use `{}` when empty).
   */
  pricing_rules?: PricingRulesObject;
}
