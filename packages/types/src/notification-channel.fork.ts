import { NotificationType } from "./notification";

/** The fork's notification types stay in the bell: no channel offers or sends them. */
export type ForkBellOnlyType =
  | typeof NotificationType.MonitoredReleaseAvailable
  | typeof NotificationType.RedditLookupsFailing
  | typeof NotificationType.WebSerialCompleted
  | typeof NotificationType.WebSerialCompletedWithGaps
  | typeof NotificationType.WebSerialFailed;

export type ForkBellOnlyCategory = "monitored" | "webSerials";

export const FORK_CHANNEL_REACH: Record<ForkBellOnlyType, "nowhere"> = {
  [NotificationType.MonitoredReleaseAvailable]: "nowhere",
  [NotificationType.RedditLookupsFailing]: "nowhere",
  [NotificationType.WebSerialCompleted]: "nowhere",
  [NotificationType.WebSerialCompletedWithGaps]: "nowhere",
  [NotificationType.WebSerialFailed]: "nowhere",
};

/** Never sent, but every event has a contract entry. */
export const FORK_WEBHOOK_CONTRACT: Record<ForkBellOnlyType, { type: string; fields: readonly [] }> = {
  [NotificationType.MonitoredReleaseAvailable]: { type: "monitored_release.available", fields: [] },
  [NotificationType.RedditLookupsFailing]: { type: "reddit_lookups.failing", fields: [] },
  [NotificationType.WebSerialCompleted]: { type: "web_serial.completed", fields: [] },
  [NotificationType.WebSerialCompletedWithGaps]: { type: "web_serial.completed_with_gaps", fields: [] },
  [NotificationType.WebSerialFailed]: { type: "web_serial.failed", fields: [] },
};
