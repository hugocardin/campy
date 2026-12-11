import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  {
    rules: {
      // Prefer next-intl wrappers so locale prefixes stay on internal routes.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "next/link",
              message: "Use Link from @/i18n/navigation (locale-aware).",
            },
            {
              name: "next/navigation",
              importNames: ["redirect", "useRouter", "usePathname"],
              message: "Use the @/i18n/navigation wrappers.",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
