import createMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import {
  mexicoFallbackRedirectPath,
  requestHostFromHeaders,
} from "@/lib/preferred-locale";
import { routing } from "./routing";

const intlMiddleware = createMiddleware(routing);

/**
 * Shared next-intl middleware instance used by `proxy.ts` and locale tests.
 * After cookie + Accept-Language miss, `.mx` / `MX` opens Spanish (#242).
 */
export function handleI18nRouting(request: NextRequest) {
  const redirectPath = mexicoFallbackRedirectPath({
    pathname: request.nextUrl.pathname,
    cookieLocale: request.cookies.get("NEXT_LOCALE")?.value,
    acceptLanguage: request.headers.get("accept-language"),
    host: requestHostFromHeaders(request.headers) || request.nextUrl.host,
    geoCountry: request.headers.get("x-vercel-ip-country"),
  });
  if (redirectPath) {
    const url = request.nextUrl.clone();
    url.pathname = redirectPath;
    return NextResponse.redirect(url);
  }
  return intlMiddleware(request);
}
