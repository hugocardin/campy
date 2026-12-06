import createMiddleware from "next-intl/middleware";
import { routing } from "./routing";

/** Shared next-intl middleware instance used by `proxy.ts` and locale tests. */
export const handleI18nRouting = createMiddleware(routing);
