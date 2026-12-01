import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";
import {
  buildBookStaySearchParams,
  type BookStayQuery,
} from "@/lib/bookings/book-query";
import {
  formatRigLengthUnitParam,
  type RigLengthUnit,
} from "@/lib/site-rig-length";

export type CampgroundDetailQuery = {
  /**
   * Guest display unit for dual rig-length labels on the detail page.
   * Written as `rigUnit=ft|m` when set (`rigLength` is not carried here —
   * detail does not filter/highlight by length yet).
   */
  rigUnit?: RigLengthUnit;
};

export type CampgroundSiteBookQuery = BookStayQuery;

export type AuthQuery = {
  /** Post-auth return path (locale-free or locale-prefixed; sanitized at auth). */
  redirect?: string;
};

export const routes = {
  home: () => "/",
  campgrounds: () => "/campgrounds",
  /**
   * Guest campground detail. Optional `rigUnit` so the sites table can lead
   * with metres when the guest filtered in m (#34).
   */
  campgroundDetail: (id: string, query?: CampgroundDetailQuery) => {
    const unit = formatRigLengthUnitParam(query?.rigUnit);
    return unit
      ? `/campgrounds/${id}?rigUnit=${unit}`
      : `/campgrounds/${id}`;
  },
  /**
   * Guest book shell for one site (D5 create-booking + simulated pay).
   * Optional stay nights on the URL so auth round-trips restore criteria (D6).
   */
  campgroundSiteBook: (
    campgroundId: string,
    siteId: string,
    query?: CampgroundSiteBookQuery,
  ) => {
    const path = `/campgrounds/${campgroundId}/sites/${siteId}/book`;
    const qs = buildBookStaySearchParams(query).toString();
    return qs ? `${path}?${qs}` : path;
  },

  auth: (query?: AuthQuery) => {
    if (!query?.redirect) return "/auth";
    const params = new URLSearchParams();
    params.set("redirect", query.redirect);
    return `/auth?${params.toString()}`;
  },
  /**
   * Non-localized PKCE / email-confirm callback (D6.1).
   * Excluded from next-intl middleware; allow-list in Supabase Redirect URLs.
   */
  authCallback: () => "/auth/callback",
  /** Soft-deleted account sign-out landing (`?reason=` allow-list on AuthPage). */
  authAccountDeleted: () => `/auth?reason=${AUTH_REASON_ACCOUNT_DELETED}`,
  profile: () => "/profile",
  profileEdit: () => "/profile/edit",
  /** Guest “My bookings” shell (empty state until Phase D writes). RLS: #55. */
  profileBookings: () => "/profile/bookings",
  platformAdmin: {
    root: () => "/platformAdmin",
    amenities: () => "/platformAdmin/amenities",
    amenityCategory: () => "/platformAdmin/amenity-categories",
    siteTypes: () => "/platformAdmin/site-types",
    campgrounds: () => "/platformAdmin/campgrounds",
    campgroundCreate: () => "/platformAdmin/campgrounds/create",
    campgroundView: (id: string) => `/platformAdmin/campgrounds/${id}`,
    campgroundEdit: (id: string) => `/platformAdmin/campgrounds/${id}/edit`,
    campgroundAmenities: (id: string) =>
      `/platformAdmin/campgrounds/${id}/amenities`,

    campgroundSites: (id: string) => `/platformAdmin/campgrounds/${id}/sites`,
    campgroundSiteCreate: (id: string) =>
      `/platformAdmin/campgrounds/${id}/sites/create`,
    campgroundSiteView: (id: string, siteId: string) =>
      `/platformAdmin/campgrounds/${id}/sites/${siteId}`,
    campgroundSiteEdit: (id: string, siteId: string) =>
      `/platformAdmin/campgrounds/${id}/sites/${siteId}/edit`,
    campgroundSiteAmenities: (id: string, siteId: string) =>
      `/platformAdmin/campgrounds/${id}/sites/${siteId}/amenities`,
    campgroundSiteAvailability: (id: string, siteId: string) =>
      `/platformAdmin/campgrounds/${id}/sites/${siteId}/availability`,
  },
} as const;
