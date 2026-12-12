import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { createIssueService } from "../dashboard/src/server/issue-service";
import { contextHash } from "../lib/context/assemble";
import { assertTestingEvidenceBinding, testingEvidenceStatus } from "../lib/context/testing-evidence";
import { localGitEnvironment } from "../lib/security/environment";
import { managedGitArgs } from "../lib/security/managed-git.mjs";
import { readIssueDocument } from "../lib/state/issues";
import { listTasks, readTask } from "../lib/state/store";
import { readWorkflowDocument } from "../lib/state/workflows";
import { projectWorkflowConsumption } from "../lib/workflows/policy";
import type { AgentExecutor } from "./agent-executor";
import { TaskOrchestrator } from "./task-orchestrator";
import { createWorkflowFixtureRoot } from "./testing/workflow-orchestrator-fixture";
import { WorkflowOrchestrator } from "./workflow-orchestrator";
import { managedWorktreeIdentity } from "./worktree";

const cases = ["accepted", "interrupted", "no-diff", "failed-verifier", "exhausted-budget"] as const;
const sourcePath = "src/normalize-label.mjs", testPath = "test/normalize-label.test.mjs";
const verifierArgs = ["--test", testPath];
const verifier = `node ${verifierArgs.join(" ")}`;
const criteria = ["Reject empty and whitespace-only strings", "Return the trimmed value for a padded nonempty string"];
const budget = { max_tasks: 2, max_attempts: 2, max_runtime_ms: 120_000, max_total_tokens: 10_000 };
const originalSource = "export const normalizeLabel = (value) => value.trim();\n";
const implementation = `export function normalizeLabel(value) {
  const label = value.trim();
  if (!label) throw new RangeError("Label must not be blank");
  return label;
}
`;
const testSource = `import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeLabel } from "../src/normalize-label.mjs";
test("${criteria[0]}", () => {
  for (const value of ["", " \\t\\n"]) assert.throws(() => normalizeLabel(value), RangeError);
});
test("${criteria[1]}", () => assert.equal(normalizeLabel("  Desk  "), "Desk"));
`;
const records: Array<Record<string, unknown>> = [];

it.each(cases)("qualifies the synthetic normalizeLabel workflow: %s", async (scenario) => {
  const startedAt = performance.now();
  const { root } = createWorkflowFixtureRoot();
  const repo = join(root, "projects/alpha");
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync("git", managedGitArgs(["-C", cwd, ...args], root), {
      env: { ...localGitEnvironment(), GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" },
      windowsHide: true, encoding: "utf8", timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const usage = (tokens: number) => ({ inputTokens: tokens - 1, cachedInputTokens: 0, outputTokens: 1, reasoningOutputTokens: 0, totalTokens: tokens });
  let workflowId = "", issueId = "", interruptedReady = false, humanActions = 0;
  const payloads: { stage: string; bytes: number }[] = [];
  let worker: TaskOrchestrator | undefined;
  try {
    const registryPath = join(root, "registry/projects.yml");
    writeFileSync(registryPath, readFileSync(registryPath, "utf8").replace("node verify.mjs", verifier));
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, sourcePath), originalSource);
    git(repo, "init", "--template=", "-b", "main");
    git(repo, "config", "user.name", "Synthetic comparison");
    git(repo, "config", "user.email", "comparison@example.invalid");
    git(repo, "add", "-A");
    git(repo, "commit", "-m", "Synthetic comparison base");
    const base = git(repo, "rev-parse", "HEAD");
    expect(git(repo, "remote")).toBe("");

    const controller = new WorkflowOrchestrator(root);
    const executor: AgentExecutor = { run: vi.fn<AgentExecutor["run"]>(async (input, emit, signal) => {
      const document = readWorkflowDocument(), owner = document.workflows[workflowId]!, stage = document.stages[owner.current_stage_id!]!;
      payloads.push({ stage: stage.kind, bytes: Buffer.byteLength(`${input.developerInstructions}\n\n${input.prompt}`, "utf8") });
      const threadId = `synthetic-${stage.kind}`, turnId = `${threadId}-turn`;
      let structuredOutput: unknown;
      let tokens = 3;
      if (stage.kind === "implementation") {
        expect(input.mode).toBe("workspace-write-verify");
        expect(input.verifyCommands).toEqual([verifier]);
        expect(realpathSync.native(input.cwd)).toBe(realpathSync.native(managedWorktreeIdentity(repo, stage.task_id!, stage.agent_id).worktreePath));
        if (scenario !== "no-diff") {
          writeFileSync(join(input.cwd, sourcePath), scenario === "failed-verifier" ? `${originalSource}\n` : implementation);
          mkdirSync(join(input.cwd, "test"));
          writeFileSync(join(input.cwd, testPath), testSource);
        }
        if (scenario === "interrupted") {
          await emit({ type: "usage", threadId, turnId, at: new Date().toISOString(), usage: usage(tokens) });
          await new Promise<never>((_resolve, reject) => {
            const abort = () => { const error = new Error("Synthetic interruption"); error.name = "AbortError"; reject(error); };
            interruptedReady = true;
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          });
        }
        if (scenario === "exhausted-budget") tokens = budget.max_total_tokens;
        structuredOutput = { status: "completed", summary: "Synthetic label implementation", commands_run: [], tests_run: [], risks: [], blockers: [], next_steps: [], artifacts: [] };
      } else {
        expect(scenario).toBe("accepted");
        expect(stage.kind).toBe("review");
        expect(input.mode).toBe("read-only");
        expect(input.verifyCommands).toEqual([]);
        expect(readFileSync(join(input.cwd, sourcePath), "utf8").replace(/\r\n/g, "\n")).toBe(implementation);
        const candidate = owner.candidate!;
        const snapshot = readIssueDocument();
        const evidenceIds = snapshot.issues[issueId]!.evidence_ids.filter((id) => {
          const entry = snapshot.evidence[id]!;
          return entry.candidate_id === candidate.candidate_id && (entry.kind === "diff" || entry.kind === "verification" && entry.status === "passed");
        });
        expect(evidenceIds).toHaveLength(2);
        structuredOutput = { schema_version: 1, kind: "review", status: "completed", verdict: "approve", findings: [], summary: "Exact criteria verified",
          evidence_ids: evidenceIds, unresolved_questions: [], risks: [], requested_decision: null, recommended_next_action: "Request exact human acceptance" };
      }
      return { finalText: "", structuredOutput, threadId, turnId, usage: usage(tokens) };
    }) };
    worker = new TaskOrchestrator({ repoRoot: root, workflows: controller, executor, maxConcurrent: 1 });
    const activeWorker = worker;
    const service = controller.service;
    const issues = createIssueService(root);
    const expectedOutcome = "Reject blank labels and preserve valid normalization";
    const proposed = issues.create({ project_id: "alpha", title: "Synthetic normalizeLabel comparison", expected_outcome: expectedOutcome,
      acceptance_criteria: criteria, assigned_role_id: "backend-engineer", criticality: "low", classification_inputs: { affected_domains: ["labels"] },
      plan: ["Update the label function", "Verify both criteria"], next_action: "Review the exact candidate", authorized_scope: { expected_outcome: expectedOutcome,
        acceptance_criteria: criteria, allowed_path_patterns: [sourcePath, testPath], excluded_path_patterns: [], allowed_change_categories: ["implementation"], explicit_exclusions: [] } });
    const issue = issues.authorize(proposed.id, proposed.revision, "synthetic-comparison-scope");
    issueId = issue.id; humanActions++;
    const request = { template_id: "trivial-change", template_version: 1, project_id: "alpha", issue_id: issueId, expected_revision: issue.revision,
      selected_agents: { "software-engineer": "backend-engineer", reviewer: "reality-checker" }, correction_enabled: false, budget };
    const preview = service.preview(request);
    expect(preview.allowed, preview.blocked_reasons.join("; ")).toBe(true);
    expect(preview.plan.stages.map(({ kind }) => kind)).toEqual(["implementation", "review"]);
    expect(preview.budget).toEqual(budget);
    const started = service.start({ request, preview_fingerprint: preview.fingerprint, confirm: true, approval_id: "synthetic-comparison-root" });
    workflowId = started.workflow.id; humanActions++;
    const writerId = started.stages[0]!.task_id!;
    const waitFinished = async (taskId: string) => {
      await vi.waitFor(() => { expect(activeWorker.activeCount).toBe(0); expect(readTask(taskId)?.lifecycle).toBe("finished"); }, { timeout: 15_000 });
      return readTask(taskId)!;
    };
    expect(await worker.runOnce()).toBe(1);
    if (scenario === "interrupted") {
      await vi.waitFor(() => expect(interruptedReady).toBe(true), { timeout: 15_000 });
      const running = service.detail(workflowId);
      service.cancel(workflowId, { expected_revision: running.workflow.revision, expected_issue_revision: readIssueDocument().issues[issueId]!.revision });
      humanActions++;
    }
    const writer = await waitFinished(writerId);
    const written = service.detail(workflowId);
    const retainedPath = managedWorktreeIdentity(repo, writerId, writer.envelope.agent).worktreePath;
    let independentExit: number | null = null;
    if (scenario === "accepted") {
      const candidate = written.workflow.candidate!;
      const testing = writer.testing_evidence!;
      const issueCandidate = readIssueDocument().candidates[candidate.candidate_id]!;
      assertTestingEvidenceBinding(testing, writer, issueCandidate);
      expect(testingEvidenceStatus(testing)).toBe("passed");
      expect(git(retainedPath, "rev-parse", "HEAD")).toBe(candidate.candidate_revision);
      expect(git(repo, "diff", "--name-only", base, candidate.candidate_revision).split(/\r?\n/)).toEqual([sourcePath, testPath]);
      const verify = spawnSync(process.execPath, verifierArgs, { cwd: retainedPath, env: localGitEnvironment(), windowsHide: true, timeout: 15_000, encoding: "utf8" });
      expect(verify.error).toBeUndefined();
      expect(verify.status, verify.stderr).toBe(0); independentExit = verify.status;
      const review = written.stages.find(({ kind }) => kind === "review")!;
      expect(await worker.runOnce()).toBe(1);
      await waitFinished(review.task_id!);
      const ready = service.detail(workflowId), decision = ready.decisions.at(-1)!;
      expect(decision.kind).toBe("candidate-acceptance");
      expect(ready.review_receipts).toEqual([expect.objectContaining({ candidate, verdict: "approve" })]);
      expect(decision.review_receipt_ids).toEqual([ready.review_receipts[0]!.id]);
      service.decide(workflowId, { expected_revision: ready.workflow.revision, expected_issue_revision: decision.expected_issue_revision,
        decision_id: decision.id, resource_fingerprint: decision.resource_fingerprint, decision: "approve", confirm: true,
        approval_id: "synthetic-comparison-acceptance", rationale: "Both criteria verified against the exact candidate", confirmed_criteria: criteria });
      humanActions++;
      expect(readIssueDocument().issues[issueId]!.status).toBe("done");
      expect(service.detail(workflowId).workflow.status).toBe("completed");
    } else {
      expect(written.stages.map(({ kind }) => kind)).toEqual(["implementation"]);
      expect(written.review_receipts).toEqual([]);
      expect(written.decisions.some(({ kind }) => kind === "candidate-acceptance")).toBe(false);
      expect(readIssueDocument().issues[issueId]!.status).not.toBe("done");
      if (scenario === "failed-verifier") {
        const testing = writer.testing_evidence!;
        expect(testing.observations).toEqual([expect.objectContaining({ command_fingerprint: contextHash(verifier), exit_code: 1 })]);
        expect(testingEvidenceStatus(testing)).toBe("failed");
      } else {
        expect(written.workflow.candidate).toBeNull();
        if (scenario === "no-diff") expect(testingEvidenceStatus(writer.testing_evidence!)).toBe("incomplete");
      }
      if (scenario === "interrupted") {
        expect(written.workflow.status).toBe("cancelled");
        expect(written.accounting).toEqual([expect.objectContaining({ observed_tokens: 3, usage_complete: false })]);
        expect(readFileSync(join(retainedPath, sourcePath), "utf8")).toBe(implementation);
      }
      if (scenario === "exhausted-budget") {
        expect(written.workflow.status).toBe("needs-decision");
        expect(written.workflow.counters.total_tokens).toBe(budget.max_total_tokens);
        expect(written.events.some(({ type }) => type === "budget-stopped")).toBe(true);
      }
    }
    const terminal = service.detail(workflowId);
    const consumption = projectWorkflowConsumption(readWorkflowDocument(), workflowId).root;
    if (scenario === "interrupted") expect(consumption.total_tokens).toBeNull();
    const expectedAttempts = scenario === "accepted" ? 2 : 1;
    expect(terminal.workflow.counters.attempts).toBe(expectedAttempts);
    expect(listTasks()).toHaveLength(expectedAttempts);
    await worker.stop();
    const restarted = new WorkflowOrchestrator(root);
    restarted.reconcile();
    expect(terminal.execution_enabled).toBe(true);
    expect(restarted.service.detail(workflowId)).toEqual({ ...terminal, execution_enabled: false });
    worker = new TaskOrchestrator({ repoRoot: root, workflows: restarted, executor, maxConcurrent: 1 });
    expect(await worker.runOnce()).toBe(0);
    expect(executor.run).toHaveBeenCalledTimes(expectedAttempts);
    expect(git(repo, "rev-parse", "refs/heads/main")).toBe(base);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(git(repo, "remote")).toBe("");
    records.push({ scenario, base, workflow_status: terminal.workflow.status, verification_receipts: writer.testing_evidence ? 1 : 0,
      review_receipts: terminal.review_receipts.length, independent_verifier_exit: independentExit, attempts: expectedAttempts,
      human_actions: humanActions, rework: 0, steps: terminal.stages.length, observed_tokens: consumption.canonical.total_tokens,
      total_tokens: consumption.total_tokens, observed_active_ms: consumption.canonical.runtime_ms, wall_ms: Math.round(performance.now() - startedAt), payloads });
  } finally {
    try { await worker?.stop(); } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
      expect(existsSync(root)).toBe(false);
    }
  }
}, 90_000);

afterAll(() => {
  const output = process.env.SURTEC_T3_COMPARISON_REPORT;
  if (!output || records.length !== cases.length) return;
  const expectedPath = join(realpathSync.native(tmpdir()), "t3-comparison.json");
  expect(resolve(output)).toBe(expectedPath);
  const report = JSON.stringify({ classification: "simulated", input_fingerprint: contextHash(JSON.stringify({ criteria, budget, verifier, originalSource, implementation, testSource })), records });
  expect(Buffer.byteLength(report, "utf8")).toBeLessThanOrEqual(8192);
  writeFileSync(expectedPath, `${report}\n`, { flag: "wx", mode: 0o600 });
});
