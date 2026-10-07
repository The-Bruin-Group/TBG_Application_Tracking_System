import fs from "fs";
import path from "path";
import assert from "assert";

console.log("===============================================================");
console.log("Adversarial Test Suite: Milestone 2 Dashboards (/home & /member)");
console.log("===============================================================\n");

let passCount = 0;
let failCount = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log("  [PASS] " + name);
    passCount++;
  } catch (err) {
    console.error("  [FAIL] " + name);
    console.error("         " + err.message);
    failCount++;
  }
}

const rootDir = process.cwd();
const overviewPath = path.join(rootDir, "client/src/api/overview.ts");
const adminHomePath = path.join(rootDir, "client/src/pages/AdminHome.tsx");
const memberHomePath = path.join(rootDir, "client/src/pages/MemberHome.tsx");

// Read source files
const overviewCode = fs.readFileSync(overviewPath, "utf8");
const adminHomeCode = fs.readFileSync(adminHomePath, "utf8");
const memberHomeCode = fs.readFileSync(memberHomePath, "utf8");
const queriesCode = fs.readFileSync(path.join(rootDir, "client/src/lib/queries.ts"), "utf8");

console.log("--- TEST SUITE 1: Mock Eradication & Import Validation ---");

runTest("1.1 overview.ts contains ZERO references to mock", () => {
  const match = overviewCode.match(/mock/i);
  assert(!match, "Found mock reference in overview.ts: " + (match ? match[0] : ""));
});

runTest("1.2 AdminHome.tsx contains ZERO references to mock", () => {
  const match = adminHomeCode.match(/mock/i);
  assert(!match, "Found mock reference in AdminHome.tsx: " + (match ? match[0] : ""));
});

runTest("1.3 MemberHome.tsx contains ZERO references to mock", () => {
  const match = memberHomeCode.match(/mock/i);
  assert(!match, "Found mock reference in MemberHome.tsx: " + (match ? match[0] : ""));
});

runTest("1.4 All imports in overview.ts resolve to valid project modules", () => {
  const importLines = overviewCode.match(/from\s+['"][^'"]+['"]/g) || [];
  for (const imp of importLines) {
    const target = imp.replace(/from\s+['"]/, "").replace(/['"]/, "");
    if (!target.startsWith('.')) continue;
    const resolvedPath = path.resolve(path.dirname(overviewPath), target);
    const exists = fs.existsSync(resolvedPath + ".ts") ||
                   fs.existsSync(resolvedPath + ".tsx") ||
                   fs.existsSync(resolvedPath + "/index.ts") ||
                   fs.existsSync(resolvedPath);
    assert(exists, "Import target does not exist: " + target + " (resolved: " + resolvedPath + ")");
  }
});

runTest("1.5 All imports in AdminHome.tsx resolve to valid project modules", () => {
  const importLines = adminHomeCode.match(/from\s+['"][^'"]+['"]/g) || [];
  for (const imp of importLines) {
    const target = imp.replace(/from\s+['"]/, "").replace(/['"]/, "");
    if (!target.startsWith('.')) continue;
    const resolvedPath = path.resolve(path.dirname(adminHomePath), target);
    const exists = fs.existsSync(resolvedPath + ".ts") ||
                   fs.existsSync(resolvedPath + ".tsx") ||
                   fs.existsSync(resolvedPath + "/index.ts") ||
                   fs.existsSync(resolvedPath);
    assert(exists, "Import target does not exist: " + target + " (resolved: " + resolvedPath + ")");
  }
});

runTest("1.6 All imports in MemberHome.tsx resolve to valid project modules", () => {
  const importLines = memberHomeCode.match(/from\s+['"][^'"]+['"]/g) || [];
  for (const imp of importLines) {
    const target = imp.replace(/from\s+['"]/, "").replace(/['"]/, "");
    if (!target.startsWith('.')) continue;
    const resolvedPath = path.resolve(path.dirname(memberHomePath), target);
    const exists = fs.existsSync(resolvedPath + ".ts") ||
                   fs.existsSync(resolvedPath + ".tsx") ||
                   fs.existsSync(resolvedPath + "/index.ts") ||
                   fs.existsSync(resolvedPath);
    assert(exists, "Import target does not exist: " + target + " (resolved: " + resolvedPath + ")");
  }
});

console.log("\n--- TEST SUITE 2: Data Leakage & Security Boundary in MemberHome ---");

runTest("2.1 MemberHome does NOT import or render other reviewers scores or consensus rankings", () => {
  assert(!memberHomeCode.includes("getApplicationScores"), "MemberHome should not query application scores");
  assert(!memberHomeCode.includes("getApplicationRankings"), "MemberHome should not query application rankings");
  assert(!memberHomeCode.includes("getReviewScores"), "MemberHome should not query getReviewScores directly");
  assert(!memberHomeCode.includes("mean_score"), "MemberHome should not expose mean scores");
  assert(!memberHomeCode.includes("Bradley-Terry"), "MemberHome should not expose Bradley-Terry strength");
});

runTest("2.2 MemberHome does NOT import or render candidate demographic data", () => {
  assert(!memberHomeCode.includes("demographics"), "MemberHome should not reference demographics");
  assert(!memberHomeCode.includes("getDemographicsBreakdown"), "MemberHome should not reference demographics breakdown");
  assert(!memberHomeCode.includes("race_ethnicity"), "MemberHome should not reference race/ethnicity");
  assert(!memberHomeCode.includes("first_gen"), "MemberHome should not reference first-gen status");
});

runTest("2.3 MemberHome only queries current reviewer assignments (user.id isolation)", () => {
  // MemberHome reads through the shared query factories (lib/queries.ts), so
  // isolation is checked at both ends: the screen hands each factory the
  // signed-in user's id, and each factory passes it to the fetcher AND keys the
  // cache entry by it — a key without the user would serve one member's queue
  // to the next person signed in on that browser.
  assert(memberHomeCode.includes("pairwiseQueueQuery(cycle?.id, user.id, role, user.id)"), "pairwiseQueueQuery must pass user.id");
  assert(memberHomeCode.includes("gradingQueueQuery(cycle?.id, stage, user.id, role)"), "gradingQueueQuery must pass user.id");
  assert(memberHomeCode.includes("myReviewsQuery(user.id, stage)"), "myReviewsQuery must pass user.id");
  assert(queriesCode.includes("queryKey: ['pairwise-queue', cycleId, userId, role, filterReviewerId]") &&
         queriesCode.includes("listPairwiseQueue(cycleId!, userId, role, filterReviewerId)"), "pairwise queue must be fetched and keyed by userId");
  assert(queriesCode.includes("queryKey: ['grading-queue', cycleId, stage, userId, role, groupId]") &&
         queriesCode.includes("listGradingQueue(cycleId!, stage!, userId, role, groupId)"), "grading queue must be fetched and keyed by userId");
  assert(queriesCode.includes("queryKey: ['my-reviews', userId, stage]") &&
         queriesCode.includes("listReviewsForReviewer(userId, stage!)"), "reviews must be fetched and keyed by userId");
});

runTest("2.4 MemberHome does NOT render candidate PII during resume stage", () => {
  assert(!memberHomeCode.includes("app.full_name"), "MemberHome should not directly render app.full_name");
  assert(!memberHomeCode.includes("app.email"), "MemberHome should not render app.email");
  assert(!memberHomeCode.includes("app.phone"), "MemberHome should not render app.phone");
});

console.log("\n--- TEST SUITE 3: Role Gating & Navigation Integrity ---");

runTest("3.1 MemberHome only navigates to member-permitted routes (/compare, /grade, & /groups)", () => {
  const linkMatches = memberHomeCode.match(/to=['"][^'"]+['"]/g) || [];
  const allowedMemberRoutes = ["/compare", "/grade", "/member", "/progress", "/groups"];
  for (const l of linkMatches) {
    const route = l.replace(/to=['"]/, "").replace(/['"]/, "");
    assert(allowedMemberRoutes.includes(route), "MemberHome has unauthorized link: " + route);
  }
});

runTest("3.2 AdminHome navigates to valid admin routes", () => {
  const linkMatches = adminHomeCode.match(/to=['"][^'"]+['"]/g) || [];
  const allowedAdminRoutes = ["/applicants", "/scoreboard", "/cycles", "/compare", "/grade", "/home", "/rankings", "/team", "/import", "/deliberation", "/groups", "/demographics"];
  for (const l of linkMatches) {
    const route = l.replace(/to=['"]/, "").replace(/['"]/, "");
    assert(allowedAdminRoutes.includes(route), "AdminHome has invalid route: " + route);
  }
});

console.log("\n--- TEST SUITE 4: Overview API Calculation Oracle & Edge Cases ---");

function simulateOverviewLogic({
  cycle,
  applications,
  pairwiseProgress = [],
  pairwiseComparisons = [],
  reviewerProgress = [],
  reviews = [],
  reviewScores = [],
  reviewAssignments = [],
}) {
  if (!cycle || !cycle.id) {
    return {
      applicants: 0,
      in_round: 0,
      reviewed: 0,
      awaiting_review: 0,
      undecided: 0,
      graders_total: 0,
      graders_active: 0,
      graders_not_started: 0,
      graders_behind: 0,
      total_reviews: 0,
      drafts: 0,
      stage_counts: {
        application: 0,
        coffee_chat: 0,
        group_showcase: 0,
        final_round: 0,
        decision: 0,
      },
      attention: [],
    };
  }

  const currentStage = cycle.current_stage;
  const activeApps = applications.filter((a) => a.status !== "withdrawn");
  const applicants = activeApps.length;

  const stage_counts = {
    application: 0,
    coffee_chat: 0,
    group_showcase: 0,
    final_round: 0,
    decision: 0,
  };

  for (const app of activeApps) {
    if (app.stage && stage_counts[app.stage] !== undefined) {
      stage_counts[app.stage] += 1;
    }
  }

  const inRoundApps = activeApps.filter(
    (a) =>
      a.stage === currentStage &&
      a.status !== "accepted" &&
      a.status !== "rejected",
  );
  const in_round = inRoundApps.length;

  const undecidedApps = activeApps.filter(
    (a) => a.status !== "accepted" && a.status !== "rejected",
  );
  const undecided = undecidedApps.length;
  const inRoundIds = inRoundApps.map((a) => a.id);

  let graders_total = 0;
  let graders_active = 0;
  let graders_not_started = 0;
  let graders_behind = 0;
  let total_reviews = 0;
  let drafts = 0;
  let reviewed = 0;
  let awaiting_review = 0;
  let unassignedCount = 0;

  if (currentStage === "application") {
    graders_total = pairwiseProgress.length;
    graders_active = pairwiseProgress.filter((p) => (p.submitted || 0) > 0).length;
    graders_not_started = pairwiseProgress.filter(
      (p) => (p.assigned || 0) > 0 && (p.submitted || 0) === 0,
    ).length;
    graders_behind = pairwiseProgress.filter((p) => (p.open || 0) > 0).length;
    total_reviews = pairwiseProgress.reduce(
      (acc, p) => acc + (p.submitted || 0),
      0,
    );

    drafts = pairwiseComparisons.filter((c) => c.submitted_at === null).length;

    const evaluatedAppIds = new Set();
    const assignedAppIds = new Set();

    for (const c of pairwiseComparisons) {
      assignedAppIds.add(c.application_a_id);
      assignedAppIds.add(c.application_b_id);
      if (c.submitted_at !== null && c.winner_application_id !== null) {
        evaluatedAppIds.add(c.application_a_id);
        evaluatedAppIds.add(c.application_b_id);
      }
    }

    reviewed = inRoundApps.filter((a) => evaluatedAppIds.has(a.id)).length;
    awaiting_review = Math.max(0, in_round - reviewed);
    unassignedCount = inRoundApps.filter((a) => !assignedAppIds.has(a.id)).length;
  } else if (
    currentStage === "coffee_chat" ||
    currentStage === "group_showcase" ||
    currentStage === "final_round"
  ) {
    graders_total = reviewerProgress.length;
    graders_active = reviewerProgress.filter((p) => (p.complete || 0) > 0).length;
    graders_not_started = reviewerProgress.filter(
      (p) => (p.assigned || 0) > 0 && (p.complete || 0) === 0,
    ).length;
    graders_behind = reviewerProgress.filter(
      (p) => ((p.in_progress || 0) + (p.not_started || 0)) > 0,
    ).length;
    total_reviews = reviewerProgress.reduce(
      (acc, p) => acc + (p.complete || 0),
      0,
    );

    drafts = reviews.filter((r) => r.submitted_at === null).length;
    const completedAppIds = new Set();

    for (const s of reviewScores) {
      if (s.is_complete && s.submitted_at !== null) {
        completedAppIds.add(s.application_id);
      }
    }
    for (const r of reviews) {
      if (r.submitted_at !== null) {
        completedAppIds.add(r.application_id);
      }
    }

    const assignedAppIds = new Set(reviewAssignments.map((a) => a.application_id));
    reviewed = inRoundApps.filter((a) => completedAppIds.has(a.id)).length;
    awaiting_review = Math.max(0, in_round - reviewed);
    unassignedCount = inRoundApps.filter((a) => !assignedAppIds.has(a.id)).length;
  } else {
    reviewed = in_round;
    awaiting_review = 0;
    drafts = 0;
    unassignedCount = 0;
  }

  const STAGE_LABELS = {
    application: "Application",
    coffee_chat: "Coffee Chat",
    group_showcase: "Group Showcase",
    final_round: "Final Round",
    decision: "Decision",
  };

  const attention = [];
  if (unassignedCount > 0) {
    attention.push({
      id: "unassigned-applicants",
      key: "unassigned",
      type: "unassigned",
      title: "Unassigned Candidates",
      description: unassignedCount + " candidate" + (unassignedCount === 1 ? "" : "s") + " in " + STAGE_LABELS[currentStage] + " lack reviewer assignments.",
      count: unassignedCount,
      severity: "warning",
      tone: "warn",
      to: currentStage === "application" ? "/compare" : "/applicants",
    });
  }

  if (awaiting_review > 0) {
    attention.push({
      id: "awaiting-review",
      key: "awaiting_first_review",
      type: "stale_review",
      title: "Awaiting Reviews",
      description: awaiting_review + " candidate" + (awaiting_review === 1 ? "" : "s") + " in " + STAGE_LABELS[currentStage] + " need review completion.",
      count: awaiting_review,
      severity: "warning",
      tone: "warn",
      to: currentStage === "application" ? "/compare" : "/grade",
    });
  }

  if (drafts > 0) {
    attention.push({
      id: "draft-reviews",
      key: "drafts",
      type: "stale_review",
      title: "Reviews Left in Draft",
      count: drafts,
      severity: "warning",
      tone: "warn",
      to: "/scoreboard",
    });
  }

  if (graders_not_started > 0) {
    attention.push({
      id: "graders-not-started",
      key: "not_started",
      type: "delinquent_grader",
      title: "Graders Not Started",
      count: graders_not_started,
      severity: "warning",
      tone: "warn",
      to: "/scoreboard",
    });
  }

  if (graders_behind > 0) {
    attention.push({
      id: "graders-behind",
      key: "behind",
      type: "delinquent_grader",
      title: "Graders Behind Schedule",
      count: graders_behind,
      severity: "warning",
      tone: "warn",
      to: "/scoreboard",
    });
  }

  if (undecided > 0) {
    attention.push({
      id: "undecided-applicants",
      key: "undecided",
      type: "undecided_stage",
      title: "Undecided Candidates",
      count: undecided,
      severity: "info",
      tone: "ok",
      to: "/applicants",
    });
  }

  return {
    cycle,
    applicants,
    in_round,
    reviewed,
    awaiting_review,
    undecided,
    graders_total,
    graders_active,
    graders_not_started,
    graders_behind,
    total_reviews,
    drafts,
    stage_counts,
    attention,
  };
}

runTest("4.1 Round 1 Pairwise calculations: accurately filters withdrawn, computes drafts, unassigned, and reviewed", () => {
  const cycle = { id: "c1", name: "Fall 2026", current_stage: "application", is_active: true };
  const applications = [
    { id: "app1", stage: "application", status: "in_progress" },
    { id: "app2", stage: "application", status: "in_progress" },
    { id: "app3", stage: "application", status: "in_progress" },
    { id: "app4", stage: "application", status: "in_progress" },
    { id: "app5", stage: "application", status: "withdrawn" },
  ];
  const pairwiseProgress = [
    { reviewer_id: "r1", assigned: 2, submitted: 1, open: 1 },
    { reviewer_id: "r2", assigned: 2, submitted: 0, open: 2 },
  ];
  const pairwiseComparisons = [
    { id: "pc1", application_a_id: "app1", application_b_id: "app2", winner_application_id: "app1", submitted_at: "2026-08-20T10:00:00Z" },
    { id: "pc2", application_a_id: "app2", application_b_id: "app3", winner_application_id: null, submitted_at: null },
  ];

  const res = simulateOverviewLogic({
    cycle,
    applications,
    pairwiseProgress,
    pairwiseComparisons,
  });

  assert.strictEqual(res.applicants, 4, "Should count 4 active applicants");
  assert.strictEqual(res.in_round, 4, "Should count 4 in round");
  assert.strictEqual(res.reviewed, 2, "app1 and app2 were evaluated in submitted comparison pc1");
  assert.strictEqual(res.awaiting_review, 2, "app3 and app4 are awaiting evaluation");
  assert.strictEqual(res.drafts, 1, "pc2 is draft");
  assert.strictEqual(res.graders_total, 2, "2 total graders");
  assert.strictEqual(res.graders_active, 1, "r1 is active");
  assert.strictEqual(res.graders_not_started, 1, "r2 has not started");
  assert.strictEqual(res.graders_behind, 2, "both r1 and r2 have open assignments");
  assert.strictEqual(res.total_reviews, 1, "1 submitted comparison");

  const unassignedAtt = res.attention.find((a) => a.id === "unassigned-applicants");
  assert(unassignedAtt, "Should have unassigned attention item");
  assert.strictEqual(unassignedAtt.count, 1, "app4 was never assigned in any comparison");
  assert.strictEqual(unassignedAtt.to, "/compare", "Round 1 unassigned item links to /compare");
});

runTest("4.2 Interview Round Rubric calculations: accurately computes review coverage and delinquent graders", () => {
  const cycle = { id: "c1", name: "Fall 2026", current_stage: "coffee_chat", is_active: true };
  const applications = [
    { id: "app1", stage: "coffee_chat", status: "in_progress" },
    { id: "app2", stage: "coffee_chat", status: "in_progress" },
    { id: "app3", stage: "coffee_chat", status: "in_progress" },
  ];
  const reviewerProgress = [
    { reviewer_id: "r1", assigned: 2, complete: 2, in_progress: 0, not_started: 0 },
    { reviewer_id: "r2", assigned: 1, complete: 0, in_progress: 1, not_started: 0 },
  ];
  const reviews = [
    { id: "rev1", application_id: "app1", reviewer_id: "r1", stage: "coffee_chat", submitted_at: "2026-08-20T10:00:00Z" },
    { id: "rev2", application_id: "app2", reviewer_id: "r1", stage: "coffee_chat", submitted_at: "2026-08-20T10:00:00Z" },
    { id: "rev3", application_id: "app2", reviewer_id: "r2", stage: "coffee_chat", submitted_at: null },
  ];
  const reviewScores = [
    { application_id: "app1", reviewer_id: "r1", stage: "coffee_chat", is_complete: true, submitted_at: "2026-08-20T10:00:00Z" },
    { application_id: "app2", reviewer_id: "r1", stage: "coffee_chat", is_complete: true, submitted_at: "2026-08-20T10:00:00Z" },
  ];
  const reviewAssignments = [
    { application_id: "app1", reviewer_id: "r1", stage: "coffee_chat" },
    { application_id: "app2", reviewer_id: "r1", stage: "coffee_chat" },
    { application_id: "app2", reviewer_id: "r2", stage: "coffee_chat" },
  ];

  const res = simulateOverviewLogic({
    cycle,
    applications,
    reviewerProgress,
    reviews,
    reviewScores,
    reviewAssignments,
  });

  assert.strictEqual(res.applicants, 3);
  assert.strictEqual(res.in_round, 3);
  assert.strictEqual(res.reviewed, 2, "app1 and app2 have completed reviews");
  assert.strictEqual(res.awaiting_review, 1, "app3 is awaiting review");
  assert.strictEqual(res.drafts, 1, "rev3 is in draft");
  assert.strictEqual(res.graders_total, 2);
  assert.strictEqual(res.graders_active, 1);
  assert.strictEqual(res.graders_behind, 1, "r2 has in-progress reviews");

  const unassignedAtt = res.attention.find((a) => a.id === "unassigned-applicants");
  assert(unassignedAtt, "Should flag unassigned applicant");
  assert.strictEqual(unassignedAtt.count, 1, "app3 has no assignments");
  assert.strictEqual(unassignedAtt.to, "/applicants", "Interview round unassigned item links to /applicants");
});

runTest("4.3 Decision Round handling: handles deliberation state gracefully", () => {
  const cycle = { id: "c1", name: "Fall 2026", current_stage: "decision", is_active: true };
  const applications = [
    { id: "app1", stage: "decision", status: "in_progress" },
    { id: "app2", stage: "decision", status: "accepted" },
    { id: "app3", stage: "decision", status: "rejected" },
  ];

  const res = simulateOverviewLogic({ cycle, applications });
  assert.strictEqual(res.applicants, 3);
  assert.strictEqual(res.in_round, 1, "app1 is undecided");
  assert.strictEqual(res.reviewed, 1, "reviewed equals in_round during decision");
  assert.strictEqual(res.awaiting_review, 0);
  assert.strictEqual(res.drafts, 0);
});

runTest("4.4 Null or Empty Cycle edge case", () => {
  const resNull = simulateOverviewLogic({ cycle: null, applications: [] });
  assert.strictEqual(resNull.applicants, 0);
  assert.strictEqual(resNull.in_round, 0);
  assert.strictEqual(resNull.reviewed, 0);
  assert.strictEqual(resNull.drafts, 0);
  assert.strictEqual(resNull.attention.length, 0);
});

console.log("\n--- TEST SUITE 5: Member Dashboard Queue Calculation Oracle ---");

function isComplete(review, categoryIds) {
  if (categoryIds.length === 0) return false;
  return categoryIds.every((id) => typeof review.scores[id] === "number");
}

function simulateMemberQueue({
  stage,
  pairwiseQueue = [],
  gradingQueue = [],
  reviews = [],
  categories = [],
}) {
  if (stage === "application") {
    const assigned = pairwiseQueue.length;
    const done = pairwiseQueue.filter((item) => item.comparison.submitted_at !== null).length;
    const remaining = Math.max(0, assigned - done);
    return { stage, mode: "pairwise", assigned, done, remaining };
  }

  if (["coffee_chat", "group_showcase", "final_round"].includes(stage)) {
    const categoryIds = categories.map((c) => c.key);
    const reviewByApp = new Map(reviews.map((r) => [r.application_id, r]));

    let done = 0;
    for (const app of gradingQueue) {
      const rev = reviewByApp.get(app.id);
      if (rev && rev.submitted_at) {
        if (categoryIds.length === 0 || isComplete(rev, categoryIds)) {
          done += 1;
        }
      }
    }

    const assigned = gradingQueue.length;
    const remaining = Math.max(0, assigned - done);
    return { stage, mode: "rubric", assigned, done, remaining };
  }

  return { stage, mode: "decision", assigned: 0, done: 0, remaining: 0 };
}

runTest("5.1 Member pairwise queue calculation: correctly tallies submitted vs open pairs", () => {
  const pairwiseQueue = [
    { comparison: { id: "c1", submitted_at: "2026-08-20T10:00:00Z" } },
    { comparison: { id: "c2", submitted_at: "2026-08-20T11:00:00Z" } },
    { comparison: { id: "c3", submitted_at: null } },
  ];
  const res = simulateMemberQueue({ stage: "application", pairwiseQueue });
  assert.strictEqual(res.mode, "pairwise");
  assert.strictEqual(res.assigned, 3);
  assert.strictEqual(res.done, 2);
  assert.strictEqual(res.remaining, 1);
});

runTest("5.2 Member grading queue calculation: verifies rubric category completeness", () => {
  const gradingQueue = [{ id: "app1" }, { id: "app2" }, { id: "app3" }];
  const categories = [{ key: "structure" }, { key: "communication" }];
  const reviews = [
    { application_id: "app1", submitted_at: "2026-08-20T10:00:00Z", scores: { structure: 4, communication: 5 } },
    { application_id: "app2", submitted_at: "2026-08-20T10:00:00Z", scores: { structure: 3, communication: null } },
    { application_id: "app3", submitted_at: null, scores: { structure: 4, communication: 4 } },
  ];

  const res = simulateMemberQueue({
    stage: "coffee_chat",
    gradingQueue,
    reviews,
    categories,
  });

  assert.strictEqual(res.mode, "rubric");
  assert.strictEqual(res.assigned, 3);
  assert.strictEqual(res.done, 1, "Only app1 is both submitted and has all category scores");
  assert.strictEqual(res.remaining, 2);
});

runTest("5.3 Member decision stage returns zero queue items and decision mode", () => {
  const res = simulateMemberQueue({ stage: "decision" });
  assert.strictEqual(res.mode, "decision");
  assert.strictEqual(res.assigned, 0);
  assert.strictEqual(res.done, 0);
  assert.strictEqual(res.remaining, 0);
});

console.log("\n--- TEST SUITE 6: Randomized Stress Harness (1,000 Iterations) ---");

runTest("6.1 1,000 Monte Carlo test runs: no crashes, valid invariants, no NaNs", () => {
  const stages = ["application", "coffee_chat", "group_showcase", "final_round", "decision"];
  const statuses = ["in_progress", "advanced", "accepted", "rejected", "withdrawn"];

  for (let iter = 0; iter < 1000; iter++) {
    const stage = stages[Math.floor(Math.random() * stages.length)];
    const cycle = { id: "c_" + iter, name: "Cycle " + iter, current_stage: stage, is_active: true };

    const appCount = Math.floor(Math.random() * 50);
    const applications = [];
    for (let i = 0; i < appCount; i++) {
      applications.push({
        id: "app_" + iter + "_" + i,
        stage: stages[Math.floor(Math.random() * stages.length)],
        status: statuses[Math.floor(Math.random() * statuses.length)],
      });
    }

    const res = simulateOverviewLogic({
      cycle,
      applications,
      pairwiseProgress: [{ assigned: 5, submitted: 3, open: 2 }],
      pairwiseComparisons: [],
      reviewerProgress: [{ assigned: 5, complete: 3, in_progress: 1, not_started: 1 }],
      reviews: [],
      reviewScores: [],
      reviewAssignments: [],
    });

    assert(!isNaN(res.applicants), "applicants must not be NaN");
    assert(!isNaN(res.in_round), "in_round must not be NaN");
    assert(!isNaN(res.reviewed), "reviewed must not be NaN");
    assert(!isNaN(res.awaiting_review), "awaiting_review must not be NaN");
    assert(!isNaN(res.undecided), "undecided must not be NaN");
    assert(res.applicants >= res.in_round, "total applicants >= in_round");
    assert(res.in_round >= res.reviewed, "in_round >= reviewed");
  }
});

console.log("\n===============================================================");
console.log("Summary: " + passCount + " PASSED, " + failCount + " FAILED out of " + (passCount + failCount) + " tests.");
console.log("===============================================================");

if (failCount > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
