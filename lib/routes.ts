import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";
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
  /** Guest book shell for one site (D5 create-booking + simulated pay). */
  campgroundSiteBook: (campgroundId: string, siteId: string) =>
    `/campgrounds/${campgroundId}/sites/${siteId}/book`,

  auth: () => "/auth",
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
