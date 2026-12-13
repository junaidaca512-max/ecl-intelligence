import { describe, expect, it } from "vitest";
import { availableRequests, OPEN_REVIEW_STATUSES, stageText } from "@/lib/workflow";

describe("period status requests", () => {
  it("allows only a lock request on an open period", () => {
    expect(availableRequests("open")).toEqual(["period_lock"]);
  });
  it("allows reopen or close on a locked period", () => {
    expect(availableRequests("locked")).toEqual(["period_reopen", "period_close"]);
  });
  it("allows nothing on a closed period", () => {
    expect(availableRequests("closed")).toEqual([]);
  });
});

describe("review stages", () => {
  it("treats only unfinished statuses as open", () => {
    expect(OPEN_REVIEW_STATUSES).toEqual(["draft", "submitted", "in_review", "returned"]);
    expect(OPEN_REVIEW_STATUSES).not.toContain("approved");
  });
  it("distinguishes a completed review from one still in progress", () => {
    expect(stageText("in_review", null)).toBe("In review.");
    expect(stageText("in_review", "2026-12-13T10:00:00Z")).toMatch(/Waiting for an approver/);
    expect(stageText("approved", null)).toMatch(/cannot be changed/);
  });
});
