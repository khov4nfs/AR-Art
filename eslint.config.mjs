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
    "scripts/**",
    // Versioned, integrity-verified vendor runtime; not application source.
    "public/ar/assets/**",
    // The original unpacked Everie source and staging build are read-only references.
    "everievn-main/**",
    ".npm-cache/**",
  ]),
]);

export default eslintConfig;
