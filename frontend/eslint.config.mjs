import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // The app's data shapes are intentionally `any`-typed (pragmatic API payloads).
      "@typescript-eslint/no-explicit-any": "off",
      // Avatars/photos are loaded from the API server via plain <img> — fine here.
      "@next/next/no-img-element": "off",
      // Copy uses apostrophes/quotes directly in JSX — intentional.
      "react/no-unescaped-entities": "off",
      // The new strict React hooks v6 rules flag valid, standard patterns
      // (fetch-then-set effects, refs read during render, etc.). Keep the
      // genuinely useful ones (purity, exhaustive-deps) as warnings.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/immutability": "off",
      "react-hooks/static-components": "off",
      "react-hooks/refs": "off",
      "react-hooks/purity": "warn",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
