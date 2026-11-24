#!/usr/bin/env python3
"""Step 1 sampling for the SWE-chat evaluation of Unstick.

Reproducible: fixed SEED, deterministic pandas sampling, metadata from
SALT-NLP/SWE-chat sessions.parquet (ODC-BY). Downloads raw transcripts into a
local cache that is never committed. Requires HF_TOKEN in the environment; the
token is only sent as an Authorization header and is never printed.

Usage:  HF_TOKEN=... python sample.py --cache /tmp/swe/raw
Output: sample.json (session ids, tool, stratum, pool) next to this script.
"""
import argparse, json, os, re, subprocess, sys
import pandas as pd

SEED = 20261124
REPO = "https://huggingface.co/datasets/SALT-NLP/SWE-chat/resolve/main"
TOOLS = {"Claude Code": "claude", "Codex": "codex", "Gemini CLI": "gemini"}
BINS = [(10, 30, "10-29"), (30, 100, "30-99"), (100, 300, "100-299"), (300, 10**9, "300+")]
PER_BIN = 35            # Claude Code and Codex: 35 per length bin -> 140 each
TARGETED_MAX = 100
FRICTION_RX = re.compile(r"\b(stuck|loop(?:ed|ing)?|repeated(?:ly)?|retr(?:y|ied|ying)|kept failing|over and over|same error)\b", re.I)


def fetch(path: str, out: str) -> bool:
    if os.path.exists(out) and os.path.getsize(out) > 0:
        return True
    tok = os.environ.get("HF_TOKEN")
    if not tok:
        sys.exit("HF_TOKEN not set")
    r = subprocess.run(["curl", "-s", "-f", "-L", "-H", f"Authorization: Bearer {tok}", "-o", out, f"{REPO}/{path}"])
    return r.returncode == 0


def length_bin(n):
    if pd.isna(n):
        return "unknown"
    for lo, hi, name in BINS:
        if lo <= n < hi:
            return name
    return "<10"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default="/tmp/swe/raw")
    ap.add_argument("--meta", default="/tmp/swe/sessions.parquet")
    args = ap.parse_args()
    os.makedirs(args.cache, exist_ok=True)
    if not os.path.exists(args.meta):
        fetch("sessions.parquet", args.meta)

    d = pd.read_parquet(args.meta)
    d = d[d.agent.isin(TOOLS) & d.transcript_path.notna()].copy()
    d["tool"] = d.agent.map(TOOLS)
    d["bin"] = d.tool_call_count.map(length_bin)
    population = d.groupby(["tool", "bin"]).size().unstack(fill_value=0)

    eligible = d[d.bin != "<10"]
    picks = []
    for tool in ["claude", "codex"]:
        for _, _, name in BINS:
            g = eligible[(eligible.tool == tool) & (eligible.bin == name)]
            picks.append(g.sample(min(PER_BIN, len(g)), random_state=SEED))
    picks.append(eligible[eligible.tool == "gemini"])  # small population: take every eligible Gemini CLI session
    rnd = pd.concat(picks)
    rnd["pool"] = "random"

    # Targeted pool: cheap metadata heuristics only, drawn from sessions NOT in the random sample.
    rest = eligible[~eligible.session_id.isin(rnd.session_id)].copy()
    rest["friction_hit"] = rest.summary_friction.fillna("").str.contains(FRICTION_RX)
    rest["tok"] = rest.input_tokens + rest.cache_read_tokens + rest.output_tokens
    score = (
        rest.friction_hit.astype(int) * 3
        + (rest.tool_call_count.rank(pct=True) > 0.95).astype(int)
        + (rest.tok.rank(pct=True) > 0.95).astype(int)
        + ((rest.tool_call_count / rest.files_touched_count.clip(lower=1)) > 60).astype(int)
    )
    rest["score"] = score
    cand = rest[rest.score >= 3].sample(frac=1, random_state=SEED).sort_values("score", ascending=False, kind="stable")
    per_tool = {"claude": 60, "codex": 30, "gemini": 10}
    tgt = pd.concat([cand[cand.tool == t].head(n) for t, n in per_tool.items()]).head(TARGETED_MAX)
    tgt["pool"] = "targeted"

    out = []
    for _, r in pd.concat([rnd, tgt]).iterrows():
        ext = ".jsonl"
        local = os.path.join(args.cache, f"{r.session_id}{ext}")
        ok = fetch(r.transcript_path, local)
        out.append({
            "session_id": r.session_id, "tool": r.tool, "bin": r.bin, "pool": r.pool,
            "transcript_path": r.transcript_path, "meta_tool_calls": None if pd.isna(r.tool_call_count) else int(r.tool_call_count),
            "duration_seconds": None if pd.isna(r.duration_seconds) else float(r.duration_seconds),
            "downloaded": bool(ok),
        })
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "sample.json"), "w") as f:
        json.dump({"seed": SEED, "dataset": "SALT-NLP/SWE-chat (ODC-BY)",
                   "population_by_tool_and_metadata_length_bin": population.to_dict(),
                   "sessions": out}, f, indent=1)
    print(f"random={len(rnd)} targeted={len(tgt)} downloaded={sum(o['downloaded'] for o in out)}")
    print(population.to_string())


if __name__ == "__main__":
    main()
