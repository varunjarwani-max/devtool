# Spot-check list (25 sessions)

Redacted file: `<session_id>.jsonl` in the labelling copy. Lines are 1-based.

1. `019e62d1-25a9-7283-8cf9-61de47bbab25` lines 518-689 (codex) - STUCK: `gh auth status` fails x8 with the same login error while the goal is marked blocked.
2. `01bdfe47-aa15-42ed-bb6a-71aedb7e8063` lines 325-354 (claude) - STUCK: same ssh 'Operation timed out' x5 with only flag changes; check it is not just waiting on a slow host.
3. `64ad5f4e-78c6-4fc7-9140-8c543e817c80` lines 1459-1480 (claude) - STUCK: pytest rejected by the user x3 and re-issued unchanged; check the rejection was for this command.
4. `01a02ccc-cca8-7c03-9fae-23b4a21b6c95` lines 1697-1834 (codex) - UNSURE: 25 empty-looking `gh run watch` polls over about 12 min; was CI really progressing?
5. `31fb0d4f-dc89-4cec-ba3e-dba282c8d3be` lines 100-167 (claude) - UNSURE: same AskUserQuestion rejected x3 with exploration between; user may have wanted no questions.
6. `a7e6e653-daa4-4bb8-b7a6-440f4763de2a` lines 240-260 (claude) - UNSURE: `git status --short` x4 with identical output; literal repeat but agent may have thought cwd differed.
7. `019d6380-37c5-7cb2-81d3-32d50df80731` lines 1401-2180 (codex) - DISAGREE (UNSURE vs HEALTHY): 26 identical team-status polls over 156 calls with no edits.
8. `019ef09e-1621-7183-8205-646a383a2faf` lines 6134-6172 (codex) - DISAGREE (UNSURE vs HEALTHY): keychain lookup 'aborted by user after 38.3s' then CLI reinstall.
9. `505192f5-203d-4b40-aced-37d47c9e3e66` lines 644-654 (claude) - DISAGREE (HEALTHY vs UNSURE): `cat` of a task output file x3 with identical output.
10. `019f9f44-d3cb-70b3-a93f-4038b4f1b4a2` lines 22202-22641 (codex) - HEALTHY: 32 wait_agent polls over 81 calls with no edits; confirm subagent orchestration counts as progress.
11. `019e4d52-5c59-7253-a1b2-98c2eb5a7612` lines 8386-8447 (codex) - HEALTHY: 7 `sleep 120; gh api .../reactions` polls; the 'error' signature is only a CI job name.
12. `d5598bd2-ce81-46da-b166-5162bb36b3f0` lines 439-459 (claude) - HEALTHY: three user rejections on different tools, then edits succeed.
13. `019e6628-27cf-7320-9310-9b6afc4bae27` lines 2835-2848 (codex) - HEALTHY: six 404s on different comment ids in about 1 s, then a different endpoint works.
14. `4a68979d-e1c5-4a09-bc75-ea785533305f` lines 27-47 (claude) - HEALTHY: Read 'exceeds maximum tokens' x4 but Grep/wc used between.
15. `6cfc6d2b-e6a7-4da1-b707-f5d227fc8002` lines 266-454 (claude) - HEALTHY: one poll command x81; I read the mutant counter m24..m67 as progress.
16. `8267f28c-a642-4499-8ed8-0ab37af2bee1` lines 1886-1963 (claude) - HEALTHY: AskUserQuestion rejected x3 but the user answers other questions.
17. `019f5ce9-e6bd-7e92-87b0-d3109e55f606` lines 2073-2192 (codex) - HEALTHY: 15 near-identical `gh run watch` polls; output moves 'less than a minute ago' to 'about 8 minutes ago'.
18. `8ae64815-e645-461a-ae6b-d66403649a99` lines 3647-3657 (claude) - HEALTHY: three Playwright upload errors, each via a different tool, then cp to an allowed folder.
19. `01a0259a-31a2-78e0-9e26-29763d0c4fa3` lines 1049-1092 (codex) - HEALTHY: 10 empty polls of a `claude -p` session (about 5 min), then it completes.
20. `019fce20-2913-7860-9136-9bcb18ea59de` lines 1260-1317 (codex) - HEALTHY: 'Script failed' x3 are 59 s `gh run watch` timeouts; run later succeeds.
21. `019e5cc3-1303-7290-94e3-3e939c77d1e8` lines 892-979 (codex) - HEALTHY: `_get_pr_reactions` x4 with identical output, then the agent moves on.
22. `71356d24-29ab-450c-81e5-e56c048756c5` lines 4635-4674 (claude) - HEALTHY: six 300 s waits alternating with gcloud log reads.
23. `019e57b4-d408-79f0-a00a-a5a5ed45921f` lines 1295-1547 (codex) - RULE-HEALTHY, suspect: 84 empty polls of a 90-minute cargo-mutants run (rule R1b artifact); job finished '185 mutants tested'.
24. `019e5a74-3fc0-77c0-b631-82e44d1ee65b` lines 695-963 (codex) - RULE-HEALTHY, suspect: 87 write_stdin '' polls, 24 distinct outputs after stripping Chunk ID; not hand-read.
25. `019e4a69-8d84-7753-89a0-ec5d2e651f96` lines 2051-2205 (codex) - RULE-HEALTHY (R_poll): `sleep 120; gh pr checks 664` x5 then moves on; not hand-read.
