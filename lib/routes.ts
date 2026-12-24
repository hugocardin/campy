import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";
import {
  BOOK_QUERY_CHECK_IN,
  BOOK_QUERY_LAST_NIGHT,
  buildBookStaySearchParams,
  type BookStayQuery,
} from "@/lib/bookings/book-query";
import {
  BOOK_QUERY_GUESTS,
  formatGuestCountParam,
} from "@/lib/guest-count";
import {
  SEARCH_QUERY_ADULTS,
  SEARCH_QUERY_CHILD_AGES,
  formatChildAgesParam,
  SEARCH_QUERY_PETS,
  normalizeAdults,
  normalizePets,
} from "@/lib/search-party";
import { isIsoDateString } from "@/lib/site-availability-blocks";
import { isUuid } from "@/lib/is-uuid";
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
  /** Carry search stay nights through to book links (D8 / A23). */
  checkIn?: string;
  lastNight?: string;
  /** Carry party size for per-person pricing (A23 / #97). */
  guests?: number;
  /** Adults for per-park child age-band pricing (#162). */
  adults?: number;
  /** Child ages at check-in (#162). */
  childAges?: number[];
  /** Pets for site eligibility and checkout (#165). */
  pets?: number;
  /** Seasonal stay browsing (#193). */
  stayType?: "seasonal";
  /** Season chosen for a seasonal self-book. */
  seasonId?: string;
};

export type CampgroundSiteBookQuery = BookStayQuery;

export type AuthQuery = {
  /** Post-auth return path (locale-free or locale-prefixed; sanitized at auth). */
  redirect?: string;
};

export const routes = {
  home: () => "/",
  campgrounds: () => "/campgrounds",
  /** Signed-in guest booking assistant (#90 slice 3). */
  assistant: () => "/assistant",
  /**
   * Guest campground detail. Optional `rigUnit` so the sites table can lead
   * with metres when the guest filtered in m (#34). Optional stay/guests so
   * book links can restore search criteria (#97).
   */
  campgroundDetail: (id: string, query?: CampgroundDetailQuery) => {
    const params = new URLSearchParams();
    const unit = formatRigLengthUnitParam(query?.rigUnit);
    if (unit) params.set("rigUnit", unit);
    if (query?.checkIn && isIsoDateString(query.checkIn)) {
      params.set(BOOK_QUERY_CHECK_IN, query.checkIn);
    }
    if (query?.lastNight && isIsoDateString(query.lastNight)) {
      params.set(BOOK_QUERY_LAST_NIGHT, query.lastNight);
    }
    const guests = formatGuestCountParam(query?.guests);
    if (guests) params.set(BOOK_QUERY_GUESTS, guests);
    const adults = normalizeAdults(query?.adults);
    if (adults != null) {
      params.set(SEARCH_QUERY_ADULTS, String(adults));
      const ages = formatChildAgesParam(query?.childAges);
      if (ages) params.set(SEARCH_QUERY_CHILD_AGES, ages);
    }
    const pets = normalizePets(query?.pets);
    if (pets != null && pets > 0) {
      params.set(SEARCH_QUERY_PETS, String(pets));
    }
    if (query?.stayType === "seasonal") params.set("stayType", "seasonal");
    if (query?.seasonId && isUuid(query.seasonId)) {
      params.set("seasonId", query.seasonId);
    }
    const qs = params.toString();
    return qs ? `/campgrounds/${id}?${qs}` : `/campgrounds/${id}`;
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
  /** Request a password-reset email. Optional sanitized post-auth redirect. */
  authForgotPassword: (query?: AuthQuery) => {
    if (!query?.redirect) return "/auth/forgot-password";
    const params = new URLSearchParams();
    params.set("redirect", query.redirect);
    return `/auth/forgot-password?${params.toString()}`;
  },
  /** Set a new password after the recovery callback. */
  authResetPassword: (query?: AuthQuery) => {
    if (!query?.redirect) return "/auth/reset-password";
    const params = new URLSearchParams();
    params.set("redirect", query.redirect);
    return `/auth/reset-password?${params.toString()}`;
  },
  /**
   * Non-localized PKCE / email-confirm / OAuth callback (D6.1 / B7).
   * Excluded from next-intl middleware; allow-list in Supabase Redirect URLs.
   */
  authCallback: () => "/auth/callback",
  /** Soft-deleted account sign-out landing (`?reason=` allow-list on AuthPage). */
  authAccountDeleted: () => `/auth?reason=${AUTH_REASON_ACCOUNT_DELETED}`,
  profile: () => "/profile",
  profileEdit: () => "/profile/edit",
  /** Guest “My bookings” list (B5.1). RLS: #55. */
  profileBookings: () => "/profile/bookings",
  /** Guest saved campgrounds (B6 bookmarks). */
  profileBookmarks: () => "/profile/bookmarks",
  /** Guest Terms of Service (draft until final legal copy; #197). */
  terms: () => "/terms",
  /** Guest Privacy Policy (draft until final legal copy; #197). */
  privacy: () => "/privacy",
  /**
   * Guest Cancellation Policy (draft until final legal copy; #197).
   * Checkout and F4 (#188) link here before payment.
   */
  cancellationPolicy: () => "/cancellation-policy",
  /** In-app notifications (#235). */
  profileNotifications: () => "/profile/notifications",
  /** Guest ↔ park message inbox (#191). */
  profileMessages: () => "/profile/messages",
  profileMessageThread: (threadId: string) => `/profile/messages/${threadId}`,
  profileMessageCompose: (query: {
    campgroundId: string;
    bookingId?: string | null;
  }) => {
    const params = new URLSearchParams();
    params.set("campgroundId", query.campgroundId);
    if (query.bookingId) params.set("bookingId", query.bookingId);
    return `/profile/messages/new?${params.toString()}`;
  },
  platformAdmin: {
    root: () => "/platformAdmin",
    amenities: () => "/platformAdmin/amenities",
    amenityCategory: () => "/platformAdmin/amenity-categories",
    siteTypes: () => "/platformAdmin/site-types",
    /** Owner plan fees and deposit refund rules (#231). */
    ownerPlans: () => "/platformAdmin/owner-plans",
    /** Notification event critical / enabled / defaults (#235). */
    notificationEvents: () => "/platformAdmin/notification-events",
    /** Platform-admin user list and role assignment (#185). */
    users: () => "/platformAdmin/users",
    /** Support admin queue: open flags grouped by review (L2.4). */
    flaggedReviews: () => "/platformAdmin/flagged-reviews",
    campgrounds: () => "/platformAdmin/campgrounds",
    campgroundCreate: () => "/platformAdmin/campgrounds/create",
    campgroundView: (id: string) => `/platformAdmin/campgrounds/${id}`,
    campgroundEdit: (id: string) => `/platformAdmin/campgrounds/${id}/edit`,
    campgroundAmenities: (id: string) =>
      `/platformAdmin/campgrounds/${id}/amenities`,
    campgroundAgeBands: (id: string) =>
      `/platformAdmin/campgrounds/${id}/age-bands`,
    campgroundPetFees: (id: string) =>
      `/platformAdmin/campgrounds/${id}/pet-fees`,
    campgroundAssistant: (id: string) =>
      `/platformAdmin/campgrounds/${id}/assistant`,
    campgroundSeasonal: (id: string) =>
      `/platformAdmin/campgrounds/${id}/seasonal`,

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
    /** Park-level bulk availability / calendar (E2). */
    campgroundAvailability: (id: string) =>
      `/platformAdmin/campgrounds/${id}/availability`,
    /** Park occupancy analytics stub (E3). */
    campgroundOccupancy: (id: string) =>
      `/platformAdmin/campgrounds/${id}/occupancy`,
    /** Park-ops bookings and arrivals (#196). */
    campgroundBookings: (id: string) =>
      `/platformAdmin/campgrounds/${id}/bookings`,
    /** Park-ops guest message inbox (#191). */
    campgroundMessages: (id: string) =>
      `/platformAdmin/campgrounds/${id}/messages`,
    campgroundMessageThread: (id: string, threadId: string) =>
      `/platformAdmin/campgrounds/${id}/messages/${threadId}`,
  },
} as const;
