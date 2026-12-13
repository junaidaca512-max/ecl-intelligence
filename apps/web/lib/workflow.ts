import { REVIEW_TYPES, type Period } from "./types";

export type RequestType = keyof typeof REVIEW_TYPES;

/** Review statuses in which an item is still open (blocks a second request on the same period). */
export const OPEN_REVIEW_STATUSES = ["draft", "submitted", "in_review", "returned"];

/** Which status change a period can be asked for, given its current status. */
export function availableRequests(status: Period["status"]): RequestType[] {
  if (status === "open") return ["period_lock"];
  if (status === "locked") return ["period_reopen", "period_close"];
  return [];
}

/** Plain-language description of where a review item is, for the person looking at it. */
export function stageText(status: string, reviewedAt: string | null): string {
  switch (status) {
    case "draft": return "Draft. The preparer has not submitted it yet.";
    case "submitted": return "Submitted. Waiting for the reviewer to start the review.";
    case "in_review": return reviewedAt ? "Review complete. Waiting for an approver." : "In review.";
    case "returned": return "Returned to the preparer for changes.";
    case "approved": return "Approved. This record is now locked and cannot be changed.";
    case "rejected": return "Rejected. This record is closed and cannot be changed.";
    case "superseded": return "Superseded by a later version.";
    default: return status;
  }
}
