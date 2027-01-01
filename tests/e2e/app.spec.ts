import { expect, test } from "@playwright/test";
import {
  attachErrorListeners,
  type PageErrorCollector,
  type SeededE2eFixtures,
  seedE2eFixtures,
} from "./helpers.js";

const EXPECTED_BOT_NAMES = [
  "Atlas-Checker",
  "Sage-Triage",
  "Forge-Implementer",
  "Vigil-Reviewer",
  "Sentinel-Auditor",
  "Probe-E2ETester",
  "Merge-ConflictResolver",
];

test.describe
  .serial("Vesper End-to-End Browser Verification", () => {
    let errorCollector: PageErrorCollector | undefined;
    let fixtures: SeededE2eFixtures;

    test.beforeEach(async ({ page }) => {
      errorCollector = attachErrorListeners(page);
    });

    test.afterEach(async () => {
      errorCollector?.assertNoErrors();
    });

    test("renders all 4 pages via navigation and direct routes with zero console or page errors", async ({
      page,
    }) => {
      await page.goto("/");
      await expect(page.getByTestId("overview-page")).toBeVisible();
      await expect(page.getByTestId("agent-status-table")).toBeVisible();
      for (const botName of EXPECTED_BOT_NAMES) {
        await expect(page.getByTestId(`bot-status-row-${botName}`)).toBeVisible();
      }

      await page.getByTestId("nav-fleet").click();
      await expect(page).toHaveURL(/\/fleet$/);
      await expect(page.getByTestId("fleet-page")).toBeVisible();

      await page.getByTestId("nav-orchestration").click();
      await expect(page).toHaveURL(/\/orchestration$/);
      await expect(page.getByTestId("orchestration-page")).toBeVisible();

      await page.getByTestId("nav-kanban").click();
      await expect(page).toHaveURL(/\/kanban$/);
      await expect(page.getByTestId("kanban-page")).toBeVisible();

      // Verify direct deep-link routes also render cleanly
      await page.goto("/fleet");
      await expect(page.getByTestId("fleet-page")).toBeVisible();
      await page.goto("/orchestration");
      await expect(page.getByTestId("orchestration-page")).toBeVisible();
      await page.goto("/kanban");
      await expect(page.getByTestId("kanban-page")).toBeVisible();
      await page.goto("/");
      await expect(page.getByTestId("overview-page")).toBeVisible();
    });

    test("executes Fleet registration, Orchestration routine + Checker run, Kanban replan + risk-tiered gating, and Overview telemetry", async ({
      page,
    }) => {
      fixtures = seedE2eFixtures();

      // 1. Fleet: Register all 3 categories (Maintainer, Collaborator, Open Source Contributor)
      await page.goto("/fleet");
      await expect(page.getByTestId("fleet-page")).toBeVisible();

      // Maintainer: acme/core-api
      await page.getByTestId("repo-url-input").fill(fixtures.maintBarePath);
      await page.getByTestId("repo-category-select").selectOption("maintainer");
      await page.getByTestId("repo-attribution-select").selectOption("require_claim_comment");
      await page.getByTestId("register-repo-submit").click();
      await expect(page.getByTestId("repo-card-acme/core-api")).toBeVisible();

      // Collaborator: acme/sdk-client
      await page.getByTestId("repo-url-input").fill(fixtures.collabBarePath);
      await page.getByTestId("repo-category-select").selectOption("collaborator");
      await page.getByTestId("repo-attribution-select").selectOption("none");
      await page.getByTestId("register-repo-submit").click();
      await expect(page.getByTestId("repo-card-acme/sdk-client")).toBeVisible();

      // Open Source Contributor: upstream/oss-cli
      await page.getByTestId("repo-url-input").fill(fixtures.contribBarePath);
      await page.getByTestId("repo-category-select").selectOption("contributor");
      await page.getByTestId("repo-attribution-select").selectOption("require_claim_comment");
      await page.getByTestId("register-repo-submit").click();
      const contribCard = page.getByTestId("repo-card-upstream/oss-cli");
      await expect(contribCard).toBeVisible();
      await expect(contribCard).toContainText("CONTRIBUTING.md");

      // Verify persistence across full page reload
      await page.reload();
      await expect(page.getByTestId("repo-card-acme/core-api")).toBeVisible();
      await expect(page.getByTestId("repo-card-acme/sdk-client")).toBeVisible();
      await expect(page.getByTestId("repo-card-upstream/oss-cli")).toBeVisible();

      // Verify bulk Re-inspect All Guidelines & editable category instructions
      await page.getByTestId("inspect-all-guidelines-btn").click();
      await expect(page.getByTestId("fleet-notice-banner")).toContainText("Re-inspected 3");

      await page.getByTestId("edit-category-policy-maintainer").click();
      await page
        .getByTestId("new-category-instruction-maintainer")
        .fill("Prefer small focused pull requests.");
      await page.getByTestId("add-category-instruction-maintainer").click();
      await page.getByTestId("save-category-policy-maintainer").click();
      await expect(page.getByTestId("category-rule-card-maintainer")).toContainText(
        "Prefer small focused pull requests.",
      );
      await page.getByTestId("edit-category-policy-maintainer").click();
      await page.getByTestId("reset-category-policy-maintainer").click();

      // 2. Orchestration: Verify 7 bots, custom prompt + bulk Save All, create routine, trigger Checker run
      await page.getByTestId("nav-orchestration").click();
      await expect(page.getByTestId("orchestration-page")).toBeVisible();

      for (const botName of EXPECTED_BOT_NAMES) {
        await expect(page.getByTestId(`roster-bot-${botName}`)).toBeVisible();
      }

      await page.getByTestId("toggle-bot-prompt-Atlas-Checker").click();
      await page
        .getByTestId("bot-prompt-input-Atlas-Checker")
        .fill("Coordinate strictly according to each repository category policy.");
      await page.getByTestId("save-all-bots-btn").click();
      await expect(page.getByTestId("orchestration-notice-banner")).toContainText(
        "Saved configuration for 1 agent bot(s).",
      );

      await page.getByTestId("routine-name-input").fill("Daily Multi-Category Sweep");
      await page.getByTestId("routine-cron-input").fill("0 9 * * *");
      await page.getByTestId("routine-category-select").selectOption("all");
      await page.getByTestId("create-routine-submit").click();
      await expect(page.getByTestId("routine-row-Daily Multi-Category Sweep")).toBeVisible();

      await page.getByTestId("run-checker-now-btn").click();
      const checkerRunsSection = page.getByTestId("checker-runs-section");
      await expect(checkerRunsSection).toContainText("completed", { timeout: 20_000 });
      await expect(checkerRunsSection).toContainText("3 queued | 4 reports");
      await expect(checkerRunsSection).toContainText("acme/core-api");
      await expect(checkerRunsSection).toContainText("acme/sdk-client");
      await expect(checkerRunsSection).toContainText("upstream/oss-cli");

      // 3. Kanban: Verify Checker proposals, replan loop, safe merge to Done, and Waiting for Approval -> Approve & Publish
      await page.getByTestId("nav-kanban").click();
      await expect(page.getByTestId("kanban-page")).toBeVisible();

      const queuedCol = page.getByTestId("kanban-col-queued");
      const queuedExecCol = page.getByTestId("kanban-col-queued_execution");
      const waitingCol = page.getByTestId("kanban-col-waiting");
      const doneCol = page.getByTestId("kanban-col-done");
      await expect(queuedExecCol).toBeVisible();

      // Verify Queued for Approval sits above the 5-column pipeline row
      const queuedBox = await queuedCol.boundingBox();
      const waitingBox = await waitingCol.boundingBox();
      expect(queuedBox).not.toBeNull();
      expect(waitingBox).not.toBeNull();
      expect((queuedBox?.y ?? 0) + (queuedBox?.height ?? 0)).toBeLessThanOrEqual(
        (waitingBox?.y ?? 0) + 4,
      );

      // Verify Kanban filter toolbar select and adjacent label do not overlap
      const toolbarLayout = await page.evaluate(() => {
        const repoSel = document.getElementById("kanban-repo-filter")?.getBoundingClientRect();
        const catLabel = document
          .querySelector('label[for="kanban-category-filter"]')
          ?.getBoundingClientRect();
        return {
          repoRight: repoSel?.right ?? 0,
          catLabelLeft: catLabel?.left ?? 0,
        };
      });
      expect(toolbarLayout.repoRight).toBeLessThanOrEqual(toolbarLayout.catLabelLeft);

      const safeMergeCard = queuedCol.locator("button", {
        hasText: "Validate and merge PR #12",
      });
      const failingPrCard = queuedCol.locator("button", {
        hasText: "Reject non-compliant PR #15",
      });
      const collabIterateCard = queuedCol.locator("button", {
        hasText: "Iterate on PR #9",
      });
      const contribClaimCard = queuedCol.locator("button", {
        hasText: "Claim attribution for #42",
      });

      await expect(safeMergeCard).toBeVisible();
      await expect(failingPrCard).toBeVisible();
      await expect(collabIterateCard).toBeVisible();
      await expect(contribClaimCard).toBeVisible();

      // 3a. Comment-to-replan on Collaborator PR #9 task
      await collabIterateCard.click();
      const modal = page.getByTestId("task-detail-modal");
      await expect(modal).toBeVisible();
      await page
        .getByTestId("replan-comment-input")
        .fill("Also summarize backoff cap configuration in the PR reply.");
      await page.getByTestId("replan-submit-btn").click();

      await expect(modal).toContainText("Rev #2");
      await expect(page.getByTestId("task-comments-list")).toContainText(
        "Also summarize backoff cap configuration in the PR reply.",
      );
      await expect(page.getByTestId("task-comments-list")).toContainText("orchestrator");
      await expect(page.getByTestId("task-proposed-action")).toBeVisible();
      await page.getByTestId("close-task-modal-btn").click();
      await expect(modal).toBeHidden();
      await expect(queuedCol.locator("button", { hasText: "Iterate on PR #9" })).toContainText(
        "Rev 2",
      );

      // 3b. Safe validated merge -> Approve & Dispatch -> Worker + Auditor -> Done + PR merged in fake-gh-state.json
      await safeMergeCard.click();
      await expect(modal).toBeVisible();
      await page.getByTestId("approve-dispatch-btn").click();

      await expect(modal).toContainText("Done", { timeout: 20_000 });
      await expect(page.getByTestId("task-turns-section")).toBeVisible();
      await expect(page.getByTestId("task-worker-result")).toContainText("Succeeded");
      await expect(page.getByTestId("task-auditor-result")).toContainText("AUDIT PASSED");
      await page.getByTestId("close-task-modal-btn").click();

      await expect(
        doneCol.locator("button", { hasText: "Validate and merge PR #12" }),
      ).toBeVisible();

      const stateAfterMerge = fixtures.readGhState();
      const mergedPr12 = stateAfterMerge.repos["acme/core-api"]?.prs.find((p) => p.number === 12);
      expect(mergedPr12?.state).toBe("MERGED");

      // 3c. Failing PR #15 -> Approve & Dispatch -> Auditor failure + blocking reasons -> Waiting for Approval
      await failingPrCard.click();
      await expect(modal).toBeVisible();
      await page.getByTestId("approve-dispatch-btn").click();

      await expect(modal).toContainText("Waiting for Approval", { timeout: 20_000 });
      await expect(page.getByTestId("task-auditor-result")).toContainText("AUDIT FAILED");
      await expect(page.getByTestId("task-blocking-reasons")).toBeVisible();
      await expect(page.getByTestId("task-draft-payload")).toContainText("review_pr");
      await page.getByTestId("close-task-modal-btn").click();

      await expect(
        waitingCol.locator("button", { hasText: "Reject non-compliant PR #15" }),
      ).toBeVisible();

      // Verify populated pipeline column body is independently scrollable and bounded
      const waitingScrollInfo = await page
        .getByTestId("kanban-col-scroll-waiting")
        .evaluate((el) => {
          const cs = window.getComputedStyle(el);
          return {
            overflowY: cs.overflowY,
            height: el.getBoundingClientRect().height,
          };
        });
      expect(waitingScrollInfo.overflowY).toBe("auto");
      expect(waitingScrollInfo.height).toBeLessThanOrEqual(700);

      // 3f. Exercise two-click Delete Card flow on a non-executing task? Keep PR #15 for Overview KPI assertion (0 / 1 waiting),
      // verify Delete Card confirmation opens & cancels cleanly.
      await waitingCol.locator("button", { hasText: "Reject non-compliant PR #15" }).click();
      await expect(modal).toBeVisible();
      await page.getByTestId("delete-task-btn").click();
      await expect(page.getByTestId("confirm-delete-task-btn")).toBeVisible();
      await page.getByTestId("close-task-modal-btn").click();

      // 3d. External public action (Collaborator PR #9 iteration) -> Waiting for Approval -> Approve & Publish -> Done
      await queuedCol.locator("button", { hasText: "Iterate on PR #9" }).click();
      await expect(modal).toBeVisible();
      await page.getByTestId("approve-dispatch-btn").click();

      await expect(modal).toContainText("Waiting for Approval", { timeout: 20_000 });
      await expect(page.getByTestId("task-auditor-result")).toContainText("AUDIT PASSED");
      await expect(page.getByTestId("task-draft-payload")).toContainText("iterate_pr");

      await page.getByTestId("approve-publish-btn").click();
      await expect(modal).toContainText("Done", { timeout: 20_000 });
      await page.getByTestId("close-task-modal-btn").click();

      await expect(doneCol.locator("button", { hasText: "Iterate on PR #9" })).toBeVisible();

      // 3e. Open Source Contributor claim attribution -> Waiting for Approval -> Approve & Publish -> Done
      await queuedCol.locator("button", { hasText: "Claim attribution for #42" }).click();
      await expect(modal).toBeVisible();
      await page.getByTestId("approve-dispatch-btn").click();

      await expect(modal).toContainText("Waiting for Approval", { timeout: 20_000 });
      await expect(page.getByTestId("task-draft-payload")).toContainText("comment_issue");
      await page.getByTestId("approve-publish-btn").click();
      await expect(modal).toContainText("Done", { timeout: 20_000 });
      await page.getByTestId("close-task-modal-btn").click();

      await expect(
        doneCol.locator("button", { hasText: "Claim attribution for #42" }),
      ).toBeVisible();

      // Verify fake-gh-state.json recorded the published PR comment and contributor claim comment
      const finalGhState = fixtures.readGhState();
      const pr9Comments =
        finalGhState.repos["acme/sdk-client"]?.prs.find((p) => p.number === 9)?.comments ?? [];
      expect(pr9Comments.length).toBeGreaterThanOrEqual(2);

      const issue42Comments =
        finalGhState.repos["upstream/oss-cli"]?.issues.find((i) => i.number === 42)?.comments ?? [];
      expect(issue42Comments.length).toBeGreaterThanOrEqual(1);
      expect(issue42Comments[0]?.body).toContain("Claiming issue #42");

      // 4. Overview: Verify KPI cards, agent status table, SVG charts, Activity Matrix, and recent events
      await page.getByTestId("nav-overview").click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByTestId("overview-page")).toBeVisible();

      await expect(page.getByTestId("kpi-bots")).toContainText("0 / 7");
      await expect(page.getByTestId("kpi-hitl")).toContainText("0 / 1");
      await expect(page.getByTestId("kpi-done")).toContainText("3");
      await expect(page.getByTestId("kpi-duration")).toContainText("3 repositories tracked");

      // Live & Historical Agent Status table (all 7 bots with doing / not-doing breakdown)
      const statusTable = page.getByTestId("agent-status-table");
      for (const botName of EXPECTED_BOT_NAMES) {
        await expect(statusTable.getByTestId(`bot-status-row-${botName}`)).toBeVisible();
      }
      await expect(statusTable).toContainText("Standby - no active execution");

      // SVG charts rendered with real data
      const timeSeriesChart = page.getByTestId("activity-timeseries-chart");
      await expect(timeSeriesChart.locator("svg rect").first()).toBeVisible();
      const bucketButtons = timeSeriesChart.locator("button");
      await expect(bucketButtons.first()).toBeVisible();
      await bucketButtons.first().hover();
      await expect(page.getByTestId("timeseries-tooltip")).toBeVisible();

      // Verify sr-only data table caption is visually clipped (no Gecko leak below axis)
      const captionClipHeight = await timeSeriesChart
        .locator("table caption")
        .evaluate((el) => el.closest("div.sr-only")?.getBoundingClientRect().height ?? 999);
      expect(captionClipHeight).toBeLessThanOrEqual(2);

      // Verify hovered bucket button aligns 1:1 with SVG active indicator line
      const midBucket = timeSeriesChart.getByTestId("timeseries-bucket-12");
      await midBucket.hover();
      const midBox = await midBucket.boundingBox();
      const svgBox = await timeSeriesChart.locator("svg").boundingBox();
      expect(midBox).not.toBeNull();
      expect(svgBox).not.toBeNull();
      const activeDotX = await timeSeriesChart
        .locator("svg circle[fill='#ffffff']")
        .evaluate((el) => Number.parseFloat(el.getAttribute("cx") ?? "-1"));
      const expectedLocalX = (midBox?.x ?? 0) + (midBox?.width ?? 0) / 2 - (svgBox?.x ?? 0);
      expect(Math.abs(activeDotX - expectedLocalX)).toBeLessThanOrEqual(2);

      const outcomeChart = page.getByTestId("outcome-category-chart");
      await expect(outcomeChart.locator("svg rect").first()).toBeVisible();
      await expect(outcomeChart).toContainText("Maintainer");
      await expect(outcomeChart).toContainText("Collaborator");
      await expect(outcomeChart).toContainText("Open Source Contributor");

      // Activity Overview Matrix populated with all 3 repos and clickable cell inspector
      const matrix = page.getByTestId("activity-matrix");
      await expect(matrix).toContainText("acme/core-api");
      await expect(matrix).toContainText("acme/sdk-client");
      await expect(matrix).toContainText("upstream/oss-cli");
      await matrix.locator("button[data-testid^='matrix-cell-']").first().click();
      await expect(page.getByTestId("matrix-cell-inspector")).toBeVisible();

      // Live Activity Feed populated with persisted workflow events
      const feed = page.getByTestId("live-activity-feed");
      await expect(feed).toContainText("checker_completed");
      await expect(feed).toContainText("task_merged");
      await expect(feed).toContainText("task_final_executed");
    });
  });
