import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { expect, it, vi } from "vitest";
import { assembleContext, type ContextTextSource, type ManifestInput } from "../lib/context/assemble";
import type { ContextConfig } from "../lib/context/types";
import { readIssueDocument } from "../lib/state/issues";
import { listTasks, readTask } from "../lib/state/store";
import type { TaskEnvelope } from "../lib/state/types";
import { readWorkflowDocument } from "../lib/state/workflows";
import { projectWorkflowConsumption } from "../lib/workflows/policy";
import type { AgentExecutor, AgentUsage } from "./agent-executor";
import { buildGovernedPrompts } from "./agent-prompt";
import { GOVERNED_RUNTIME_CONTEXT_PROFILE } from "./runtime-context-profile";
import { TaskOrchestrator } from "./task-orchestrator";
import { createAuthorizedWorkflowIssue, createWorkflowFixtureRoot, output } from "./testing/workflow-orchestrator-fixture";
import { WorkflowOrchestrator } from "./workflow-orchestrator";

const budget = { max_tasks: 2, max_attempts: 2, max_runtime_ms: 120_000, max_total_tokens: 10_000 };

function comparePayloads() {
  const { limits } = parse(readFileSync("registry/context-policy.yml", "utf8")) as ContextConfig;
  const verifier = "node verify.mjs";
  const criteria = "Keep the label «café» readable and reject empty input.";
  const scope = "Edit only src/labels.mjs.";
  const input: ManifestInput = {
    schema_version: 1, project_id: "synthetic", role_id: "software-engineer", agent_id: "backend-engineer",
    task_kind: "implementation", sandbox: "workspace-write", tools: ["inspect", "edit-authorized-scope", "verify-configured"],
    approval_rules: ["publication"], budget: { max_attempts: 1, max_runtime_ms: 60_000, max_total_tokens: 5_000 }, limits,
    excluded_categories: [], selected_categories: [], omitted_sources: [],
    routing: { work_scale: "trivial", action: "direct", review_depth: "focused", qa_required: false, reasons: ["Synthetic bounded work"],
      delegation: { admitted: false, executable: false, reasons: ["No delegation"] } },
    testing: { mode: "functional", minimum_review_depth: "focused", runner_ids: [], commands: [verifier], reasons: ["Configured local verifier"], requires_red_evidence: false },
  };
  const envelope: TaskEnvelope = { id: "synthetic-payload", source: "issue", project: input.project_id, task_type: input.task_kind,
    agent: input.agent_id, title: "Synthetic label criteria", instructions: `${criteria}\n${scope}`, repo_path: "synthetic",
    branch: "main", sandbox: input.sandbox, expected_outputs: ["Structured result"], requires_human_approval: true, self_verify: true, metadata: {} };
  const required: ContextTextSource[] = [
    { id: "project/AGENTS.md", layer: "instructions", source_type: "instruction", reason: "Required project rules", sensitivity: "local", text: "Use the configured verifier." },
    { id: "issue/criteria", layer: "issue", source_type: "record", reason: "Approved criteria and scope", sensitivity: "local", text: `${criteria}\n${scope}` },
    { id: "policy/verification", layer: "execution-policy", source_type: "policy", reason: "Required verification", sensitivity: "local", text: verifier },
  ];
  const optional: ContextTextSource = { ...required[1]!, id: "project/notes/labels.md", reason: "Optional duplicate background" };
  const baseline = assembleContext(input, [...required, optional]);
  const bounded = assembleContext({ ...input, omitted_sources: [optional.id] }, required);
  expect(bounded.manifest.omitted_sources).toEqual([optional.id]);
  expect(bounded.manifest.sources).toEqual(baseline.manifest.sources.filter(({ id }) => id !== optional.id));
  expect(bounded.manifest).toMatchObject({ tools: input.tools, sandbox: input.sandbox, approval_rules: input.approval_rules,
    budget: input.budget, limits, routing: input.routing, testing: input.testing });
  const measure = ({ rendered, manifest }: ReturnType<typeof assembleContext>) => {
    const { developerInstructions, prompt, bytes, lines } = buildGovernedPrompts(rendered, envelope, limits, undefined, GOVERNED_RUNTIME_CONTEXT_PROFILE);
    const transmitted = `${developerInstructions}\n\n${prompt}`;
    expect(bytes).toBe(Buffer.byteLength(transmitted, "utf8"));
    expect(bytes).toBeGreaterThan(transmitted.length);
    for (const requiredText of [criteria, scope, verifier]) expect(transmitted).toContain(requiredText);
    return { context_bytes: manifest.total_bytes, context_lines: manifest.total_lines, prompt_bytes: bytes, prompt_lines: lines, sources: manifest.sources.length };
  };
  const comparison = { baseline: measure(baseline), bounded: measure(bounded) };
  const saved = comparison.baseline.prompt_bytes - comparison.bounded.prompt_bytes;
  expect(saved).toBeGreaterThan(0);
  expect(saved).toBe(comparison.baseline.context_bytes - comparison.bounded.context_bytes);
  expect(comparison.baseline.sources - comparison.bounded.sources).toBe(1);
  const oversized = { ...envelope, instructions: `${envelope.instructions}\n${"é".repeat(limits.max_bytes)}` };
  expect(() => buildGovernedPrompts(bounded.rendered, oversized, limits, undefined, GOVERNED_RUNTIME_CONTEXT_PROFILE)).toThrow(/Complete execution prompt exceeds the admitted context budget/);
  return { ...comparison, saved_prompt_bytes: saved, omitted_source: optional.id,
    required_sources: bounded.manifest.sources.map(({ id, revision }) => ({ id, revision })) };
}

function removeFixture(root: string) {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
  expect(existsSync(root)).toBe(false);
}

function verifyPreviewCapacity() {
  const { root, state } = createWorkflowFixtureRoot();
  try {
    const issueId = createAuthorizedWorkflowIssue(root);
    const { service } = new WorkflowOrchestrator(root);
    const request = { template_id: "trivial-change", template_version: 1, project_id: "alpha", issue_id: issueId,
      expected_revision: readIssueDocument().issues[issueId]!.revision, correction_enabled: false,
      selected_agents: { "software-engineer": "backend-engineer", reviewer: "reality-checker" }, budget };
    const ready = service.preview(request);
    expect(ready.allowed, ready.blocked_reasons.join("; ")).toBe(true);
    expect(ready.plan.stages.map(({ kind }) => kind)).toEqual(["implementation", "review"]);
    expect(ready.budget).toEqual(budget);
    const denied = (["max_tasks", "max_attempts"] as const).map((limit) => {
      const input = { ...request, budget: { ...budget, [limit]: 1 } };
      const blocked = service.preview(input);
      expect(blocked.allowed).toBe(false);
      expect(blocked.blocked_reasons).toContain("Root budget cannot cover the finite selected sequence");
      expect(() => service.start({ request: input, preview_fingerprint: blocked.fingerprint, confirm: true, approval_id: "synthetic-short-budget" })).toThrow();
      return limit;
    });
    expect(listTasks()).toEqual([]);
    expect(existsSync(join(state, "workflows/workflows.json"))).toBe(false);
    return { budget, required_stages: ready.plan.stages.length, denied_insufficient_caps: denied };
  } finally {
    removeFixture(root);
  }
}

const nonzeroUsage: AgentUsage = { inputTokens: 10, cachedInputTokens: 3, outputTokens: 7, reasoningOutputTokens: 2, totalTokens: 17 };
const zeroUsage: AgentUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };

async function observeUsage(scenario: "complete" | "zero" | "incomplete" | "duplicate") {
  const { root, state } = createWorkflowFixtureRoot();
  const sample = scenario === "zero" ? zeroUsage : nonzeroUsage;
  const finalUsage = scenario === "incomplete" ? null : sample;
  const observations = scenario === "duplicate" ? 2 : 1;
  const executor: AgentExecutor = { run: vi.fn<AgentExecutor["run"]>(async (_input, emit) => {
    for (let index = 0; index < observations; index++) {
      await emit({ type: "usage", at: new Date().toISOString(), threadId: "synthetic-cost-thread", turnId: "synthetic-cost-turn", usage: sample });
    }
    return { threadId: "synthetic-cost-thread", turnId: "synthetic-cost-turn", usage: finalUsage, finalText: "", structuredOutput: output() };
  }) };
  const controller = new WorkflowOrchestrator(root);
  const worker = new TaskOrchestrator({ repoRoot: root, workflows: controller, executor, maxConcurrent: 1 });
  try {
    const issueId = createAuthorizedWorkflowIssue(root);
    const request = { template_id: "analysis", template_version: 1, project_id: "alpha", issue_id: issueId,
      expected_revision: readIssueDocument().issues[issueId]!.revision, selected_agents: { "portfolio-analyst": "product-manager" },
      budget: { ...budget, max_tasks: 1, max_attempts: 1 } };
    const preview = controller.service.preview(request);
    expect(preview.allowed, preview.blocked_reasons.join("; ")).toBe(true);
    const started = controller.service.start({ request, preview_fingerprint: preview.fingerprint, confirm: true, approval_id: "synthetic-cost-scope" });
    const taskId = started.stages[0]!.task_id!;
    expect(await worker.runOnce()).toBe(1);
    await vi.waitFor(() => {
      expect(worker.activeCount).toBe(0);
      expect(readTask(taskId)?.lifecycle).toBe("finished");
    }, { timeout: 15_000 });

    const document = readWorkflowDocument();
    const owner = document.workflows[started.workflow.id]!;
    const view = projectWorkflowConsumption(document, owner.id);
    const charges = Object.values(document.accounting);
    expect(charges).toHaveLength(1);
    const charge = charges[0]!;
    expect(charge).toMatchObject({ workflow_id: owner.id, stage_id: started.stages[0]!.id, task_id: taskId,
      attempt: 1, observed_tokens: sample.totalTokens, usage_complete: finalUsage !== null });
    expect(view.binding).toMatchObject({ issue_id: issueId, workflow_id: owner.id, stage_id: charge.stage_id, task_id: taskId, execution_id: charge.execution_id });
    expect(view.root.canonical).toMatchObject({ total_tokens: sample.totalTokens, attempts: 1, accounting_complete: finalUsage !== null });
    expect(view.root.total_tokens).toBe(finalUsage?.totalTokens ?? null);
    expect(view.root.runtime_ms).toBe(finalUsage ? charge.active_runtime_ms : null);
    expect(owner.status).toBe(finalUsage ? "waiting-human" : "needs-decision");
    expect(readTask(taskId)?.outcome).toBe(finalUsage ? "completed" : "needs-review");
    const ledgerPath = join(state, "workflows/workflows.json");
    const beforeReplay = readFileSync(ledgerPath);
    controller.reconcile();
    new WorkflowOrchestrator(root).reconcile();
    expect(await worker.runOnce()).toBe(0);
    expect(readFileSync(ledgerPath)).toEqual(beforeReplay);
    expect(listTasks()).toHaveLength(1);
    expect(executor.run).toHaveBeenCalledOnce();
    return { scenario, issue_id: issueId, workflow_id: owner.id, stage_id: charge.stage_id, run_id: charge.execution_id, status: owner.status,
      attempts: view.root.canonical.attempts, roles: started.grant.role_assignments.length, steps: started.stages.length,
      observations, observed_tokens: charge.observed_tokens, total_tokens: view.root.total_tokens,
      observed_active_ms: charge.active_runtime_ms, active_ms: view.root.runtime_ms,
      input_tokens: finalUsage?.inputTokens ?? null, output_tokens: finalUsage?.outputTokens ?? null, cached_input_tokens: finalUsage?.cachedInputTokens ?? null };
  } finally {
    try { await worker.stop(); } finally { removeFixture(root); }
  }
}

it("records comparable payloads, budget refusals and usage provenance without a live runtime", async () => {
  const payload = comparePayloads();
  const capacity = verifyPreviewCapacity();
  const usage = [];
  for (const scenario of ["complete", "zero", "incomplete", "duplicate"] as const) usage.push(await observeUsage(scenario));
  const report = { outcome: "simulated", payload, capacity, usage, provider: null, model: null, subscription_quota: null, api_equivalent_cost: null };
  const reportPath = process.env.SURTEC_T3_COST_REPORT;
  if (reportPath) {
    const expectedPath = join(realpathSync.native(tmpdir()), "t3-cost-evidence.json");
    expect(resolve(reportPath)).toBe(expectedPath);
    const serialized = `${JSON.stringify(report)}\n`;
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(8192);
    writeFileSync(expectedPath, serialized, { flag: "wx", mode: 0o600 });
    expect(JSON.parse(readFileSync(expectedPath, "utf8"))).toEqual(report);
  }
}, 90_000);
