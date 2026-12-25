const READING_PATHS = Object.freeze([
  "server/src/modules/audiobookshelf/**",
  "server/src/modules/reading-session/**",
  "server/src/modules/user-book-status/**",
  "server/src/db/schema/**",
  "server/test/e2e/**",
  "scripts/e2e/**",
  "scripts/db/**",
]);

export const FORK_E2E_SUITES = Object.freeze({
  audiobookshelf: {
    id: "audiobookshelf",
    name: "Audiobookshelf",
    timeout: 45,
    lane: "full",
    description: "Session edits against repeated Audiobookshelf ingest, and the outbound position push",
    // A vitest file filter: runs audiobookshelf-session-edits and audiobookshelf-position-push.
    vitestTarget: "test/audiobookshelf-",
    junitOutput: "../test-results/server/audiobookshelf-e2e-junit.xml",
    prepareDedicatedDatabase: true,
    useDedicatedDatabase: true,
    changedPaths: [...READING_PATHS, "server/test/audiobookshelf-session-edits.e2e-spec.ts", "server/test/audiobookshelf-position-push.e2e-spec.ts"],
  },
  "reading-false-finish": {
    id: "reading-false-finish",
    name: "Reading False Finish",
    timeout: 45,
    lane: "full",
    description: "Finishes taken back when their sessions are deleted or changed, with forced Audiobookshelf syncs",
    vitestTarget: "test/reading-false-finish.e2e-spec.ts",
    junitOutput: "../test-results/server/reading-false-finish-e2e-junit.xml",
    prepareDedicatedDatabase: true,
    useDedicatedDatabase: true,
    changedPaths: [...READING_PATHS, "server/test/reading-false-finish.e2e-spec.ts"],
  },
});
