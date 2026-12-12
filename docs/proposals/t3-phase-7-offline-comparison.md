# T3 Phase 7 offline comparison plan

**Status.** The owner approved refining the Phase 7 design and requested the exact candidate and check list. This checkpoint is documentation and read-only identification. The comparison driver, disposable checkouts and executions remain pending. See the [Phase 7 roadmap](../roadmap/factory-local-poc.md#t3-phase-7-design--adoption-decision).

## Pinned sides

| Side | Identity |
| --- | --- |
| Baseline | Local `master`, current T3 branch HEAD and `add7629` resolve to `add762912449c805e20d37607993781f3eefe4bf`. Git tree `fffaa13ca1a8a8866ad917fbbe641ac8525e2f30`. The index has no staged changes. The shared working tree has pending changes and cannot act as the baseline. |
| T3 candidate | Prospective Git tree `efc3243a07cb6ab86ae3df10f35bb48ad71b3b44`. SHA-256 of the selected-file manifest `b4eb7baa87af8a2c8aa43986960f76ce34dd07556633464078a113dd63a486ab`. The tree was computed in memory using the baseline tree plus the eleven normalized postimages below. No Git tree object, branch, worktree, commit or patch file was written. |

The manifest is UTF-8 with LF and a final newline. Its first line is the baseline commit. Subsequent lines are `<mode> <postimage-sha256> <repository-relative-path>` in ordinal path order. Every listed mode is `100644`. Check the baseline and the per-file hashes before materializing anything. After materialization, check the candidate's Git tree before adding the common driver. The historical Chromium PASS exercised the shared working tree, including pending recovered-delivery work. It is historical UI evidence. The newly pinned, separated candidate has yet to run its own controls.

| Candidate path | Included delta | Normalized postimage SHA-256 |
| --- | --- | --- |
| `dashboard/src/server/workflow-api.test.ts` | Hunks 2 and 7. Add the evidence imports and the `T3 normalizeLabel offline pilot` group. | `78ecfb2398887359eb196a31f749b3656d088773256acb68bb56bb627b6a32f6` |
| `dashboard/src/ui/components/WorkflowPanel.test.tsx` | Full normalized file. | `fb498425eac2b88e7e49efdae5b6a341d816b42f4d3ce57de911f4e68fbfea61` |
| `dashboard/src/ui/components/WorkflowPanel.tsx` | Full normalized file. | `7dc28545efb2843e815224d5ea734c8dc40ccf498a953e5cde90f305e1976410` |
| `runner/codex-app-server.test.ts` | Full normalized file. | `f096c5e684f66af024e4a0f302aecd5648a86e4d8e465ddaad676c732a4fd7b9` |
| `runner/codex-app-server.ts` | Full normalized file. | `5b30f0837a2e5222e37096a0000aae8130e7e4bc6f51294dfe39205086b92c30` |
| `runner/codex-executor.test.ts` | Full normalized file. | `a70ba3b2f543cfa52fef71f82becaf32218cd9f90cec68842b048fa397349c73` |
| `runner/codex-executor.ts` | Full normalized file. | `1e474efa595353e001dd6d23edc86f63e55c06b0601c1309676a02082ddb7e2f` |
| `runner/t3-cost-evidence.test.ts` | Full normalized file. | `ec3a20b5a97d4f3e00e1e743c0d100d10f04cf373ed418f4708e77c7291259bf` |
| `runner/workflow-orchestrator.test.ts` | Hunks 1–5 and 19. Add the Windows qualification and durable acceptance recovery fixtures and their imports and clean-review option. | `16e5647dd3bb2ce1865fd29812b689d18f7a53696ab2fd827259163fa2a5846e` |
| `runner/worktree.test.ts` | Full normalized file. | `2b39b899fdfa40f6910edc5192bb0fce5492c3923034825f6410e06911390065` |
| `scripts/playwright-local-app-smoke.ts` | Hunks 1, 3–8, 10–13 and 16. In hunk 9 retain the deletion and the first two added lines. In hunk 15 retain the first seven added lines. | `3aedd231956b5ccfde5bf892740d76ac6b65fa6494b212eb86bb254bdc7c5fa2` |

Hunk numbers are one-based within each file of `git --no-optional-locks -c diff.algorithm=myers -c diff.indentHeuristic=true diff --text --no-ext-diff --no-textconv --unified=0 add7629 -- <path>`. A partial hunk consumes its baseline deletion, if any, and inserts only the specified prefix of added lines. In the smoke's ninth hunk, the unchanged baseline brace closes `workflowCampaign`. The excluded additions define the recovered-delivery fixture. Its imports, setup and assertions also remain outside the candidate. The read-only projection checked the complete hunks against the current normalized files before selecting the T3 subset and reconstructed the original Git tree from its entries as a check on the tree calculation.

In `workflow-api.test.ts`, keep the baseline setup of the pre-existing API cases and exclude the recovered-delivery test-cost optimization. In `workflow-orchestrator.test.ts`, keep the baseline T010/T013 fixture and case optimizations outside T3. The rest of the working-tree delta is excluded by default. This includes the recovered-delivery API, UI, CLI, schemas, Harness specs and private diagnostics, the `inspectCandidateTree` optimization in `runner/worktree.ts`, scaffold fixture optimizations, local artifacts and both roadmap documents. Preserve those changes in place.

## Exact prospective file list

| File | Use |
| --- | --- |
| `runner/t3-offline-comparison.test.ts` | Only new executable file. Copy its exact verified bytes to both disposable checkouts after pinning the sides. Each checkout loads its own production modules. Reuse `runner/testing/workflow-orchestrator-fixture.ts`, the local workflow and issue services, and the injected fake executor. Embed the small project fixture, source and verifier in the driver. |
| `docs/roadmap/factory-local-poc.md` | Record aggregated results and the adoption recommendation after both sides have terminal, verified evidence. |
| `docs/proposals/t3-phase-7-offline-comparison.md` | This reviewed plan and pin manifest. Update only if a side, path or check changes and the revised scope is reviewed. |

The comparison creates only disposable Git repositories, fixture state and a bounded sanitized aggregate in an explicitly owned temporary directory. The driver may write only `src/normalize-label.mjs` and `test/normalize-label.test.mjs` in the synthetic managed candidate. The trusted verifier is `node --test test/normalize-label.test.mjs`. Reuse the Phase 4 two-attempt and two-role synthetic plan with 120 active seconds, 10,000 simulated tokens and correction disabled. Record the same synthetic issue criteria, registered verifier bytes, fixture base, dependency versions and fake outputs on both sides. No existing production, review, test or lockfile changes are part of the driver delta.

## Proposed checks in order

1. **Preflight both sides.** Verify the baseline and candidate Git trees, exact path set and driver digest, and use the same pinned Node, Git, pnpm 10.24.0 and installed dependencies tied to the unchanged lockfile. Confirm the fixtures have no remotes, no normal Surtec state and no callable real executor. Use direct Git and separate owned short TEMP/TMP roots. Stop before execution if any identity or dependency is unknown.
2. **Common controls.** On each side, run the same three existing controls. Require three passes and a clean teardown.

   ```powershell
   pnpm exec vitest run runner/workflow-orchestrator.test.ts dashboard/src/server/workflow-api.test.ts -t 'durable stop precedes an in-flight abort|an actual turn reaching its root token cap|seals implementation and current quality review before exact human acceptance' --bail=1 --passWithNoTests=false
   ```

3. **Candidate-specific controls.** Run the startup and restart qualifications on the separated T3 tree. The expected counts are two and five respectively. These are qualification checks, not paired scores.

   ```powershell
   pnpm exec vitest run runner/codex-app-server.test.ts runner/codex-executor.test.ts -t 'rejects a process startup error without exposing native details|rejects an already-aborted run without spawning' --bail=1 --passWithNoTests=false
   pnpm exec vitest run runner/worktree.test.ts runner/workflow-orchestrator.test.ts -t 'Windows worktree ownership|Windows managed worktree qualification|durable candidate acceptance recovery' --bail=1 --passWithNoTests=false
   ```

4. **Typecheck and compare.** After adding the byte-identical driver, run these two commands first on the baseline, then on T3. Run the five-case comparison once per side. Require exit 0, both output streams closed, the fixture removed, and a complete paired report.

   ```powershell
   pnpm typecheck
   pnpm exec vitest run runner/t3-offline-comparison.test.ts --bail=1 --passWithNoTests=false
   ```

| Case | Required observation |
| --- | --- |
| Verified candidate and acceptance | Exact in-scope diff and unchanged source. Independently run the verifier on the exact isolated candidate. Require bound verification and review, a separate simulated human decision and durable local acceptance. |
| Interrupted attempt | Retain observed charges and any isolated edits. If terminal usage is uncertain, retain a null final total and observe no automatic replacement across reconciliation. |
| Missing diff | A finished writer with no candidate must not admit review or acceptance. |
| Failed verification | The real verifier fails and the candidate does not reach acceptance. |
| Exhausted budget | The recorded limit prevents further work, preserves observed charges and leaves no unexpected successor. |

Keep the 900-second ceiling per command. Stop on the first unexpected failure or unknown, and compare only outcomes that share a proven input and criterion. Record workflow/payload sizes and evidence coverage, wall and active times, attempts, human approvals, rework, and simulated usage separately. A missing baseline capability is an unavailable comparison with recorded reason. An expected refusal is a passing case only when both effects and state match its assertions. No full Chromium smoke, provider call, live pilot or publication is in this scope.
