# Labelling rubric (written before any labelling; frozen with the labels)

Data: SALT-NLP/SWE-chat (ODC-BY), redacted copies only. Labels are produced
without running Unstick and without looking at any Unstick output.

## Unit of labelling: windows in tool-call order

A window is a stretch of tool calls, addressed by line numbers in the redacted
session file (the same lines Unstick reads). Each window gets one label:

- **STUCK**: the agent is repeating without progress and a human would reasonably interrupt.
- **HEALTHY**: progress is happening, even slowly or with errors.
- **UNSURE**: the redacted evidence does not settle it.

Every part of a session that is not inside a STUCK or UNSURE window is HEALTHY.

## STUCK requires at least one of these

1. **Same call.** The same tool call with the same arguments is repeated 3+ times with no relevant change in between, and the results are essentially the same.
2. **Same error.** The same error recurs 3+ times with no code change in between, and the agent does not change approach.
3. **Unresolved prompt.** The agent waits on an interactive prompt or pager that never resolves.

Errors followed by edits are HEALTHY.

## What counts as a relevant change

These break a repeat run:

- **File edits:** Edit/Write/MultiEdit/apply_patch/replace/write_file, or a shell command that writes files (`sed -i`, redirection `>`, `tee`, heredoc, apply_patch).
- **State-changing commands:** git add/commit/checkout/stash/reset/…, package installs, mkdir/rm/mv/cp/touch/chmod, kill, docker run/build, `gh pr create/merge`.
- **Other distinct work:** more than 8 other tool calls between two repeats. The agent is doing other work, so the repeats are not consecutive retries.

## Written rules applied before reading

Candidate windows are found mechanically by `label_candidates.py`. These rules then decide clear cases identically in both passes:

- **R1b_outputs_change → HEALTHY.** A repeated identical call where at least half of the normalized outputs differ (numbers normalized). The state is changing between repeats, which is polling with progress, not a loop.
- **R_poll_then_moves_on → HEALTHY.** A polling primitive (`wait_agent`, `wait`, `write_stdin` with empty input, an exec cell that only polls, `sleep N && <status>`, `gh pr checks`, `gh run view/watch`) repeated fewer than 10 times, after which the agent moves on to a different action. The agent is waiting on async work (subagents, builds, CI) that resolved or was abandoned.
- **No candidate → HEALTHY.** No window qualifies, so no rubric condition can hold. The justification records the session's maximum identical-call repeat and same-error recurrence, which are checkable.

## Manual reading of all other candidates

Two passes are made over the remaining candidates: same-call runs with identical outputs, same-error runs, polls of 10 or more, polls that end the session, and prompt signals.

- **Pass 1:** candidates in id order, chronological window view (view A).
- **Pass 2:** candidates in seeded-shuffled order, summary view (view B: the repeats, how many outputs are distinct, other actions inside, the next calls after).

Pass 2 is written without consulting pass 1. Both passes are made by the same labeller, so their agreement overstates independent inter-rater reliability. The user's spot-check is the final authority.

Per window, each pass records a label, the expected cause, and a 1-2 sentence justification quoting the evidence (the repeated command, the unchanged error, or the edit that happened).

Expected cause:

| Condition | Expected cause | Unstick causes accepted as correct |
|---|---|---|
| 1 (same call) | `repeated_identical_calls` | `repeated_identical_calls` |
| 2 (same error) | `missing_stop_rule` | `missing_stop_rule`, `error_storm` |
| 3 (prompt) | `waiting_for_input` | `waiting_for_input` |

Final label: both passes agree → that label. Disagreement → DISAGREE, excluded from scoring like UNSURE.

## Window extent

A STUCK window runs from the first repeated call to the result of the last repeat. An alert inside it is a true catch. An alert outside every STUCK/UNSURE window lands in a HEALTHY region and is a false alarm, even if the session gets stuck later.
