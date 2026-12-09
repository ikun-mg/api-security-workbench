import typescript from "@typescript-eslint/parser";
import vue from "vue-eslint-parser";

const rules = {
  "no-dupe-keys": "error",
  "no-unreachable": "error",
  "no-unsafe-finally": "error",
  "valid-typeof": "error",
};
export default [
  { files: ["scripts/**/*.mjs"], rules },
  {
    files: ["apps/*/src/**/*.ts"],
    languageOptions: { parser: typescript },
    rules,
  },
  {
    files: ["apps/web/src/**/*.vue"],
    languageOptions: {
      parser: vue,
      parserOptions: { parser: typescript, extraFileExtensions: [".vue"] },
    },
    rules,
  },
];
