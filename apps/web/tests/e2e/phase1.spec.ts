import { expect, test, type Page } from "@playwright/test";
import { createUser, enrolMfa, RUN, shot, signIn, type User } from "./helpers";

/**
 * Phase 1 end-to-end journey through the real UI, API, Auth, Storage and database:
 * onboarding with MFA, organisation set-up, client, entity, engagement and team, a reporting period,
 * a three-person lock approval with a query, the locked period, evidence with a hash, the audit log,
 * ethical walls, and navigation with no placeholder screens.
 */
test.describe.configure({ mode: "serial" });

const s: { admin?: User; prep?: User; rev?: User; appr?: User; outsider?: User; clientUrl?: string; engagementUrl?: string;
  periodUrl?: string; reviewUrl?: string } = {};
const CLIENT = `E2E Client ${RUN}`;

const dialog = (page: Page) => page.getByRole("dialog");
const navTo = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name, exact: true }).click();

test.beforeAll(async () => {
  s.admin = await createUser("admin", "E2E Admin", false);
  s.prep = await createUser("prep", "E2E Preparer", true);
  s.rev = await createUser("rev", "E2E Reviewer", true);
  s.appr = await createUser("appr", "E2E Approver", true);
  s.outsider = await createUser("out", "E2E Outsider", true);
});

test("AC1 an administrator onboards with MFA and creates the organisation", async ({ browser }) => {
  const page = await signIn(browser, s.admin!);
  await expect(page).toHaveURL(/\/onboarding\/profile/);
  await page.getByLabel("Full name").fill("E2E Admin");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/organisation\/new/);
  await expect(page.getByRole("button", { name: "Create organisation" })).toBeDisabled();
  await page.getByRole("link", { name: "Set it up first" }).click();
  await expect(page).toHaveURL(/\/mfa/);
  await enrolMfa(page, s.admin!);
  await expect(page).toHaveURL(/\/organisation\/new/);
  await page.getByLabel("Organisation name").fill(`E2E Firm ${RUN}`);
  await page.getByRole("button", { name: "Create organisation" }).click();
  await expect(page).toHaveURL(/\/organisation$/);

  for (const u of [s.prep!, s.rev!, s.appr!, s.outsider!]) {
    await page.getByRole("button", { name: "Invite member" }).click();
    await dialog(page).getByLabel("E-mail").fill(u.email);
    await dialog(page).getByLabel("Full name").fill(u.name);
    await dialog(page).getByRole("button", { name: "Send invitation" }).click();
    await expect(dialog(page).getByText("already had an account and was added")).toBeVisible();
    await dialog(page).getByRole("button", { name: "Close" }).click();
  }
  for (const u of [s.prep!, s.rev!, s.appr!, s.outsider!]) await expect(page.getByRole("cell", { name: u.name })).toBeVisible();
  await shot(page, "01-organisation");
  await page.context().close();
});

test("AC2 the administrator sets up a client, engagement, team and entity", async ({ browser }) => {
  const page = await signIn(browser, s.admin!);
  await navTo(page, "Clients");
  await page.getByRole("button", { name: "New client" }).click();
  await dialog(page).getByLabel("Client name").fill(CLIENT);
  await dialog(page).getByLabel("Corporate ECL").check();
  await dialog(page).getByRole("button", { name: "Create client" }).click();
  await expect(page.getByRole("heading", { name: CLIENT })).toBeVisible();
  s.clientUrl = new URL(page.url()).pathname;
  // Ethical walls: an admin manages set-up but cannot see client data before joining an engagement.
  await expect(page.getByText("visible only to engagement team members")).toBeVisible();

  await page.getByRole("button", { name: "New engagement" }).click();
  await dialog(page).getByLabel("Engagement name").fill("FY2026 IFRS 9 ECL");
  await dialog(page).getByRole("button", { name: "Create engagement" }).click();
  await expect(page.getByRole("heading", { name: "FY2026 IFRS 9 ECL" })).toBeVisible();
  s.engagementUrl = new URL(page.url()).pathname;

  for (const [u, role] of [[s.admin!, "manager"], [s.prep!, "preparer"], [s.rev!, "reviewer"], [s.appr!, "approver"]] as const) {
    await page.getByRole("button", { name: "Add team member" }).click();
    await dialog(page).getByLabel("Person").selectOption(u.id);
    await dialog(page).getByLabel("Role").selectOption(role);
    await dialog(page).getByRole("button", { name: "Add" }).click();
    await expect(dialog(page)).toBeHidden();
  }
  await expect(page.getByRole("cell", { name: "E2E Approver" })).toBeVisible();

  await page.goto(s.clientUrl);
  await page.getByRole("button", { name: "Add entity" }).click();
  await dialog(page).getByLabel("Legal name").fill("E2E Trading LLC");
  await dialog(page).getByLabel("Jurisdiction").fill("ae");
  await dialog(page).getByLabel("Functional currency").selectOption("AED");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("cell", { name: "E2E Trading LLC" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "AE", exact: true })).toBeVisible();
  await shot(page, "02-client");
  await page.goto(s.engagementUrl!);
  await shot(page, "03-engagement");
  await page.context().close();
});

test("AC3 the preparer creates a period, uploads evidence and requests a lock", async ({ browser }) => {
  const page = await signIn(browser, s.prep!);
  await page.goto(s.engagementUrl!);
  await page.getByRole("button", { name: "New period" }).click();
  await dialog(page).getByLabel("Legal entity").selectOption({ label: "E2E Trading LLC" });
  await dialog(page).getByLabel("Label").fill("FY2026");
  await dialog(page).getByLabel("Period start").fill("2026-01-01");
  await dialog(page).getByLabel("Reporting date").fill("2026-12-31");
  await dialog(page).getByRole("button", { name: "Create period" }).click();
  await expect(page.getByRole("heading", { name: "FY2026: E2E Trading LLC" })).toBeVisible();
  s.periodUrl = new URL(page.url()).pathname;
  await expect(page.getByText("31 Dec 2026").first()).toBeVisible();

  await page.getByRole("button", { name: "Upload file" }).click();
  await page.getByLabel("File", { exact: true }).setInputFiles({ name: "board-minutes.txt", mimeType: "text/plain", buffer: Buffer.from(`Board minutes ${RUN}`) });
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(page.getByRole("cell", { name: "board-minutes.txt" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe("board-minutes.txt");
  await shot(page, "04-period-open");

  await page.getByRole("button", { name: "Request: lock period" }).click();
  await dialog(page).getByLabel("Reason").fill("Year-end figures are final.");
  await dialog(page).getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(/\/reviews\//);
  s.reviewUrl = new URL(page.url()).pathname;
  // Separation of duties: the preparer is never offered review or approval actions.
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await page.getByRole("button", { name: "Submit for review" }).click();
  await dialog(page).getByLabel("Reviewer").selectOption(s.rev!.id);
  await dialog(page).getByRole("button", { name: "Submit for review" }).click();
  await expect(page.getByText("Waiting for the reviewer")).toBeVisible();
  await expect(page.getByText(/^[0-9a-f]{64}$/)).toBeVisible();
  await page.context().close();
});

test("AC4 the reviewer raises a query, which blocks completion until answered and resolved", async ({ browser }) => {
  const rev = await signIn(browser, s.rev!);
  await navTo(rev, "Reviews and approvals");
  await rev.getByRole("link", { name: /Lock period: FY2026/ }).click();
  await rev.getByRole("button", { name: "Start review" }).click();
  await dialog(rev).getByRole("button", { name: "Start review" }).click();
  await expect(rev.getByText("In review.")).toBeVisible();
  await rev.getByLabel("Comment").fill("Please confirm the board approved these figures.");
  await rev.getByLabel("Type").selectOption("query");
  await rev.getByRole("button", { name: "Post" }).click();
  await expect(rev.getByText("1 open query")).toBeVisible();
  await shot(rev, "05-review-query");
  await rev.getByRole("button", { name: "Complete review" }).click();
  await dialog(rev).getByLabel("Reason").fill("Reviewed.");
  await dialog(rev).getByRole("button", { name: "Complete review" }).click();
  await expect(dialog(rev).getByText("Resolve all open queries before completing the review")).toBeVisible();
  await dialog(rev).getByRole("button", { name: "Close" }).click();

  const prep = await signIn(browser, s.prep!);
  await prep.goto(s.reviewUrl!);
  await prep.getByLabel("Response").fill("Confirmed: minutes uploaded as evidence.");
  await prep.getByRole("button", { name: "Respond" }).click();
  await expect(prep.getByText("Confirmed: minutes uploaded as evidence.")).toBeVisible();
  await expect(prep.getByRole("button", { name: "Mark query resolved" })).toHaveCount(0);
  await prep.context().close();

  await rev.reload();
  await rev.getByRole("button", { name: "Mark query resolved" }).click();
  await expect(rev.getByText(/resolved by E2E Reviewer/)).toBeVisible();
  await rev.getByRole("button", { name: "Complete review" }).click();
  await dialog(rev).getByLabel("Reason").fill("Reviewed against the board minutes. No exceptions.");
  await dialog(rev).getByRole("button", { name: "Complete review" }).click();
  await expect(rev.getByText("Waiting for an approver")).toBeVisible();
  await expect(rev.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await rev.context().close();
});

test("AC5 approval needs MFA, locks the period and freezes the record", async ({ browser }) => {
  const page = await signIn(browser, s.appr!);
  await page.goto(s.reviewUrl!);
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(dialog(page).getByText("Approval needs a session verified")).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Approve" })).toBeDisabled();
  await dialog(page).getByRole("link", { name: "Verify now" }).click();
  await enrolMfa(page, s.appr!);
  await expect(page).toHaveURL(new RegExp(s.reviewUrl!));
  await page.getByRole("button", { name: "Approve" }).click();
  await dialog(page).getByLabel("Note (optional)").fill("Approved.");
  await dialog(page).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved. This record is now locked")).toBeVisible();
  await shot(page, "06-review-approved");
  await expect(page.getByRole("button", { name: "Add a comment" })).toHaveCount(0);
  await expect(page.getByLabel("Comment")).toHaveCount(0);

  await page.goto(s.periodUrl!);
  await expect(page.getByText("This period is locked")).toBeVisible();
  await shot(page, "07-period-locked");
  await page.context().close();

  const prep = await signIn(browser, s.prep!);
  await prep.goto(s.periodUrl!);
  await expect(prep.getByText("This period is locked")).toBeVisible();
  await expect(prep.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await expect(prep.getByRole("button", { name: "Request: reopen period" })).toBeVisible();
  await prep.context().close();
});

test("AC6 ethical walls: an organisation member outside the engagement sees none of its data", async ({ browser }) => {
  const page = await signIn(browser, s.outsider!);
  await page.goto(s.periodUrl!);
  await expect(page.getByText("Period not found")).toBeVisible();
  await page.goto(s.reviewUrl!);
  await expect(page.getByText("Review item not found")).toBeVisible();
  await page.goto(s.engagementUrl!);
  await expect(page.getByText("Engagement not found")).toBeVisible();
  await page.goto("/reviews");
  await page.getByLabel("Show").selectOption("all");
  await expect(page.getByText("No review items yet.")).toBeVisible();
  await page.context().close();
});

test("AC7 the audit log records the journey and exports to CSV", async ({ browser }) => {
  const page = await signIn(browser, s.admin!);
  await navTo(page, "Audit log");
  await page.getByLabel("Record type").selectOption("review_items");
  await expect(page.getByRole("cell", { name: "E2E Approver" }).first()).toBeVisible();
  await page.getByLabel("Record type").selectOption("");
  await page.getByLabel("Action").selectOption("EVIDENCE_DOWNLOAD");
  await expect(page.getByRole("cell", { name: "E2E Preparer" }).first()).toBeVisible();
  await shot(page, "08-audit-log");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("audit-log.csv");
  const text = await (await file.createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  expect(text.split("\n")[0]).toContain("actor,action,table");
  expect(text).toContain("EVIDENCE_DOWNLOAD");
  await page.context().close();
});

test("AC8 every navigation item opens a working screen (no placeholders)", async ({ browser }) => {
  const page = await signIn(browser, s.admin!);
  const nav = page.getByRole("navigation", { name: "Main" });
  const labels = await nav.getByRole("link").allTextContents();
  expect(labels.length).toBeGreaterThanOrEqual(6);
  for (const label of labels) {
    await nav.getByRole("link", { name: label, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    const body = (await page.locator("main").textContent()) ?? "";
    expect(body).not.toMatch(/coming soon|not implemented|placeholder|lorem ipsum|404/i);
  }
  await page.goto("/standards");
  await expect(page.getByText("IFRS 9 5.5.3").first()).toBeVisible();
  await shot(page, "09-standards");
  await page.goto("/");
  await shot(page, "00-dashboard");
  await page.context().close();
});
