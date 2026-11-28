import { SiteType } from "@/entities/site-type";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

type SiteTypeRow = {
  id: string | number;
  code: string;
  is_lodging: boolean;
  requires_max_rig: boolean;
  allows_driveway: boolean;
  guest_filterable: boolean;
  label_en: string;
  label_fr: string;
};

function toDomain(row: SiteTypeRow): SiteType {
  return {
    id: String(row.id),
    code: row.code.trim(),
    is_lodging: Boolean(row.is_lodging),
    requires_max_rig: Boolean(row.requires_max_rig),
    allows_driveway: Boolean(row.allows_driveway),
    guest_filterable: Boolean(row.guest_filterable),
    label_en: row.label_en.trim(),
    label_fr: row.label_fr.trim(),
  };
}

export const getAllSiteTypes = cache(
  async (): Promise<ActionResult<SiteType[]>> => {
    try {
      const supabase = await createClient();

      const result = await handleDbResponse(
        supabase
          .from("site_types")
          .select(
            "id, code, is_lodging, requires_max_rig, allows_driveway, guest_filterable, label_en, label_fr",
          )
          .order("code"),
      );

      if (!result.success) {
        return result;
      }

      const siteTypes = (result.data as SiteTypeRow[]).map(toDomain);

      return resultSuccess(siteTypes);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
