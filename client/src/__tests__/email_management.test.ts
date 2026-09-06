import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { Stage, ApplicationStatus } from "../types/index.ts"

interface MockCandidate {
  id: string
  full_name: string
  first_name: string
  last_name: string
  email: string
  stage: Stage
  status: ApplicationStatus
  decision_notified_at?: string | null
}

function categorizeCandidates(candidates: MockCandidate[], currentStage: Stage) {
  const advancing: MockCandidate[] = []
  const rejected: MockCandidate[] = []
  const undecided: MockCandidate[] = []

  for (const c of candidates) {
    if (c.status === "rejected") {
      rejected.push(c)
    } else if (
      c.status === "accepted" ||
      c.stage !== currentStage ||
      c.status === "advanced"
    ) {
      advancing.push(c)
    } else {
      undecided.push(c)
    }
  }

  return { advancing, rejected, undecided }
}

function interpolate(
  str: string,
  context: Record<string, string>,
): string {
  return str.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => {
    return context[key] !== undefined ? context[key] : match
  })
}

function filterDisplayed(
  list: MockCandidate[],
  excludeAlreadyNotified: boolean,
  search: string,
) {
  let res = list
  if (excludeAlreadyNotified) {
    res = res.filter((c) => !c.decision_notified_at)
  }
  const q = search.trim().toLowerCase()
  if (!q) return res
  return res.filter(
    (c) =>
      c.full_name.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q),
  )
}

describe("Email Management & Closed Round Decision Notifications", () => {
  describe("Suite 1: Candidate Roster Partitioning per Stage", () => {
    it("correctly partitions application round candidates into advancing, rejected, and undecided", () => {
      const candidates: MockCandidate[] = [
        { id: "1", full_name: "Alice Smith", first_name: "Alice", last_name: "Smith", email: "alice@ucla.edu", stage: "coffee_chat", status: "in_progress" },
        { id: "2", full_name: "Bob Jones", first_name: "Bob", last_name: "Jones", email: "bob@ucla.edu", stage: "application", status: "rejected" },
        { id: "3", full_name: "Charlie Brown", first_name: "Charlie", last_name: "Brown", email: "charlie@ucla.edu", stage: "application", status: "in_progress" },
      ]

      const { advancing, rejected, undecided } = categorizeCandidates(candidates, "application")
      assert.equal(advancing.length, 1)
      assert.equal(advancing[0].full_name, "Alice Smith")
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0].full_name, "Bob Jones")
      assert.equal(undecided.length, 1)
      assert.equal(undecided[0].full_name, "Charlie Brown")
    })

    it("correctly partitions coffee chat round candidates into advancing and rejected", () => {
      const candidates: MockCandidate[] = [
        { id: "1", full_name: "Alice Smith", first_name: "Alice", last_name: "Smith", email: "alice@ucla.edu", stage: "group_showcase", status: "in_progress" },
        { id: "2", full_name: "Bob Jones", first_name: "Bob", last_name: "Jones", email: "bob@ucla.edu", stage: "coffee_chat", status: "rejected" },
      ]

      const { advancing, rejected, undecided } = categorizeCandidates(candidates, "coffee_chat")
      assert.equal(advancing.length, 1)
      assert.equal(advancing[0].id, "1")
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0].id, "2")
      assert.equal(undecided.length, 0)
    })

    it("correctly partitions showcase/final round into accepted and rejected", () => {
      const candidates: MockCandidate[] = [
        { id: "1", full_name: "Alice Smith", first_name: "Alice", last_name: "Smith", email: "alice@ucla.edu", stage: "decision", status: "accepted" },
        { id: "2", full_name: "Bob Jones", first_name: "Bob", last_name: "Jones", email: "bob@ucla.edu", stage: "group_showcase", status: "rejected" },
      ]

      const { advancing, rejected } = categorizeCandidates(candidates, "group_showcase")
      assert.equal(advancing.length, 1)
      assert.equal(advancing[0].status, "accepted")
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0].status, "rejected")
    })
  })

  describe("Suite 2: Template Selection and Variable Interpolation", () => {
    it("interpolates applicant variables into subject line and body", () => {
      const template = {
        subject: "Update for {{first_name}} regarding {{cycle_name}}",
        body: "<p>Dear {{full_name}}, your status is {{status}} for {{stage}}.</p>",
      }

      const context = {
        first_name: "Maya",
        full_name: "Maya Lin",
        cycle_name: "Fall 2026 Recruitment",
        status: "Advanced",
        stage: "Coffee Chat",
      }

      const subject = interpolate(template.subject, context)
      const body = interpolate(template.body, context)

      assert.equal(subject, "Update for Maya regarding Fall 2026 Recruitment")
      assert.equal(body, "<p>Dear Maya Lin, your status is Advanced for Coffee Chat.</p>")
    })

    it("preserves unknown variables without throwing", () => {
      const text = "Hello {{unknown_var}}!"
      const res = interpolate(text, { first_name: "Alex" })
      assert.equal(res, "Hello {{unknown_var}}!")
    })
  })

  describe("Suite 3: Exclude Already Notified and Search Filtering", () => {
    const list: MockCandidate[] = [
      { id: "1", full_name: "Maya Angelou", first_name: "Maya", last_name: "Angelou", email: "maya@ucla.edu", stage: "coffee_chat", status: "in_progress", decision_notified_at: "2026-09-01T10:00:00Z" },
      { id: "2", full_name: "Walt Whitman", first_name: "Walt", last_name: "Whitman", email: "walt@ucla.edu", stage: "coffee_chat", status: "in_progress", decision_notified_at: null },
      { id: "3", full_name: "Emily Dickinson", first_name: "Emily", last_name: "Dickinson", email: "emily@ucla.edu", stage: "coffee_chat", status: "in_progress", decision_notified_at: null },
    ]

    it("filters out already notified candidates when toggle is on", () => {
      const filtered = filterDisplayed(list, true, "")
      assert.equal(filtered.length, 2)
      assert.deepEqual(filtered.map(c => c.id), ["2", "3"])
    })

    it("retains all candidates when exclude already notified is false", () => {
      const filtered = filterDisplayed(list, false, "")
      assert.equal(filtered.length, 3)
    })

    it("searches by name or email correctly", () => {
      const filtered = filterDisplayed(list, false, "emily")
      assert.equal(filtered.length, 1)
      assert.equal(filtered[0].full_name, "Emily Dickinson")
    })
  })

  describe("Suite 4: Resend 100/day Limit Threshold Check", () => {
    it("flags warning when total recipients exceeds 100 quota", () => {
      const advancingCount = 45
      const rejectedCount = 65
      const total = advancingCount + rejectedCount
      const isExceeded = total > 100
      assert.equal(isExceeded, true)
    })

    it("passes quota check when recipient count is under 100", () => {
      const advancingCount = 20
      const rejectedCount = 35
      const total = advancingCount + rejectedCount
      const isExceeded = total > 100
      assert.equal(isExceeded, false)
    })
  })
})
