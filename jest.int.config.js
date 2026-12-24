/** @type {import('jest').Config} */
export default {
  testEnvironment: "node",
  extensionsToTreatAsEsm: [".ts"],
  moduleNameMapper: { "^(\\.{1,2}/.*)\\.js$": "$1" },
  transform: {
    "^.+\\.ts$": [
      "@swc/jest",
      {
        jsc: { parser: { syntax: "typescript", tsx: false }, target: "es2022" },
        module: { type: "es6" },
      },
    ],
  },
  setupFiles: ["<rootDir>/test/int-setup-env.js"],
  testMatch: ["<rootDir>/test/**/*.int.test.ts"],
  forceExit: true,
};
