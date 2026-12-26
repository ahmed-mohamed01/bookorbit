/** Which cover dashboard shelves show for a book that has both an ebook and an audiobook. */
export const DASHBOARD_SHELF_COVERS = ["library", "audiobook", "ebook"] as const;

export type DashboardShelfCovers = (typeof DASHBOARD_SHELF_COVERS)[number];
