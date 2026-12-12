export const discoverSuite = {
  id: "discover",
  name: "Discover",
  timeout: 60,
  lane: "full",
  description: "Personal picks, library ownership, dismissals, source toggles and scheduled refreshes",
  vitestTarget: "test/discover.e2e-spec.ts",
  junitOutput: "../test-results/server/discover-e2e-junit.xml",
  prepareDedicatedDatabase: true,
  useDedicatedDatabase: true,
  changedPaths: [
    "server/src/modules/discover/**",
    "server/test/discover.e2e-spec.ts",
    "server/test/e2e/app-harness.ts",
    "packages/types/src/discover.ts",
  ],
};
