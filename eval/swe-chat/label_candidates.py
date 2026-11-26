#!/usr/bin/env python3
"""Labeller-side tooling (independent of Unstick's code and output).

Parses each redacted session itself, finds every stretch where the written
rubric COULD hold (candidate windows), and renders two different views of each
candidate for two separate labelling passes. Regions with no candidate cannot
satisfy any rubric condition and are labelled HEALTHY with auto-generated,
checkable evidence (max identical repeat, max same-error recurrence, prompts).

Window coordinates are 1-based line numbers in the redacted file, the same
lines Unstick reads, so alerts can be mapped without Unstick defining windows.
Usage: python label_candidates.py --red /tmp/swe/redacted --out /tmp/swe/label
"""
import argparse, hashlib, json, os, random, re
from collections import defaultdict

EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch", "write_file", "edit_file", "replace"}
SHELL_TOOLS = {"Bash", "exec_command", "shell_command", "shell", "exec", "js", "write_stdin"}
VOLATILE_KEYS = {"description", "timeout", "timeout_ms", "yield_time_ms", "max_output_tokens", "max_tokens", "justification", "sandbox_permissions"}
SHELL_WRITE = re.compile(r"apply_patch|\*\*\* Begin Patch|\bsed\s+-i|\bperl\s+-pi|\btee\b|(?<![<>&\d])>(?!&)\s*[\w./~-]|cat\s*<<|writeFile|\.write_text\(|open\([^)]*['\"]w")
STATE_CHANGE = re.compile(r"\bgit\s+(?:add|commit|checkout|switch|stash|merge|rebase|reset|push|pull|cherry-pick|restore|apply|am)\b|\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add|remove)\b|\bpip3?\s+install\b|\buv\s+(?:add|sync|pip)\b|\b(?:mkdir|rm|mv|cp|touch|chmod|kill|pkill|killall)\s|\bdocker\s+(?:run|build|compose|restart|stop)\b|\bgh\s+(?:pr\s+(?:create|merge|edit)|run\s+rerun)\b")
PROMPT_END = re.compile(r"(\(END\)|--More--|Password:|passphrase[^\n]*:|\[y/N\]\??|\[Y/n\]\??|\(y/n\)\??|Press (?:any key|enter|RETURN)[^\n]*|waiting for input[^\n]*)\s*$", re.I)
NONZERO = re.compile(r"(?:Process exited with code|Exit code:?)\s*([1-9]\d*)|^Script failed", re.I | re.M)
MAX_GAP = 8
MIN_REPEAT = 3


def text_of(c):
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "\n".join(text_of(x.get("text", x.get("content", ""))) if isinstance(x, dict) else str(x) for x in c)
    if isinstance(c, dict):
        return json.dumps(c)
    return ""


def norm_args(tool, args):
    if isinstance(args, dict):
        a = {k: v for k, v in args.items() if k not in VOLATILE_KEYS}
        return json.dumps(a, sort_keys=True)[:600]
    return str(args)[:600]


def err_sig(out):
    lines = [l for l in out.splitlines() if l.strip()]
    pick = next((l for l in lines if re.search(r"error|failed|exception|not found|denied|cannot|refused|traceback", l, re.I)
                 and not re.match(r"\s*(Chunk ID|Wall time|Exit code|Process exited|Original token)", l)), lines[0] if lines else "")
    return re.sub(r"\d+", "#", pick.strip().lower())[:160]


def is_edit(tool, args_raw):
    if tool in EDIT_TOOLS:
        return True
    if tool in SHELL_TOOLS and SHELL_WRITE.search(args_raw or ""):
        return True
    return False


def extract(path):
    calls, by_id = [], {}
    with open(path) as f:
        for ln, line in enumerate(f, 1):
            try:
                o = json.loads(line)
            except Exception:
                continue
            t = o.get("type")
            if t in ("assistant", "user") and isinstance(o.get("message"), dict):
                content = o["message"].get("content")
                if not isinstance(content, list):
                    continue
                for b in content:
                    if not isinstance(b, dict):
                        continue
                    if b.get("type") == "tool_use":
                        args = b.get("input") or {}
                        c = {"line": ln, "tool": b.get("name"), "sig": f"{b.get('name')}::{norm_args(b.get('name'), args)}",
                             "args": json.dumps(args)[:2000], "ts": o.get("timestamp"), "rline": None, "err": False, "out": ""}
                        by_id[b.get("id")] = c
                        calls.append(c)
                    elif b.get("type") == "tool_result":
                        c = by_id.get(b.get("tool_use_id"))
                        if c:
                            out = text_of(b.get("content"))
                            c.update(rline=ln, out=out, err=bool(b.get("is_error")) or bool(NONZERO.search(out[:4000])))
            elif t == "response_item":
                p = o.get("payload") or {}
                pt = p.get("type")
                if pt in ("function_call", "custom_tool_call"):
                    raw = p.get("arguments", p.get("input"))
                    try:
                        args = json.loads(raw) if isinstance(raw, str) else raw
                    except Exception:
                        args = raw
                    c = {"line": ln, "tool": p.get("name"), "sig": f"{p.get('name')}::{norm_args(p.get('name'), args)}",
                         "args": (raw if isinstance(raw, str) else json.dumps(raw))[:2000], "ts": o.get("timestamp"), "rline": None, "err": False, "out": ""}
                    by_id[p.get("call_id")] = c
                    calls.append(c)
                elif pt in ("function_call_output", "custom_tool_call_output"):
                    c = by_id.get(p.get("call_id"))
                    if c:
                        out = text_of(p.get("output"))
                        try:
                            j = json.loads(out) if out.startswith("{") else None
                            if isinstance(j, dict):
                                ec = (j.get("metadata") or {}).get("exit_code")
                                if isinstance(ec, int) and ec != 0:
                                    c["err"] = True
                                out = text_of(j.get("output", out))
                        except Exception:
                            pass
                        c.update(rline=ln, out=out, err=c["err"] or bool(NONZERO.search(out[:4000])))
    for i, c in enumerate(calls):
        c["ord"] = i + 1
        c["edit"] = is_edit(c["tool"], c["args"])
        c["change"] = c["edit"] or (c["tool"] in SHELL_TOOLS and bool(STATE_CHANGE.search(c["args"] or "")))
        c["esig"] = err_sig(c["out"]) if c["err"] else None
        c["ohash"] = hashlib.sha1(re.sub(r"\d+(\.\d+)?", "#", c["out"]).encode()).hexdigest()[:6]
    return calls


def runs(calls, key):
    """Maximal runs of the same key with no edit between occurrences and gaps <= MAX_GAP calls."""
    by = defaultdict(list)
    for c in calls:
        k = key(c)
        if k:
            by[k].append(c)
    out = []
    for k, occ in by.items():
        cur = [occ[0]]
        for prev, nxt in zip(occ, occ[1:]):
            between = calls[prev["ord"]:nxt["ord"] - 1]
            if nxt["ord"] - prev["ord"] - 1 <= MAX_GAP and not any(b["change"] for b in between) and not prev["change"]:
                cur.append(nxt)
            else:
                if len(cur) >= MIN_REPEAT:
                    out.append((k, cur))
                cur = [nxt]
        if len(cur) >= MIN_REPEAT:
            out.append((k, cur))
    return out


def short(s, n):
    s = re.sub(r"\s+", " ", s or "").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def view_a(calls, lo, hi):
    rows = []
    sel = calls[max(0, lo - 2): min(len(calls), hi + 2)]
    if len(sel) > 12:
        sel = sel[:6] + [None] + sel[-5:]
    for c in sel:
        if c is None:
            rows.append(f"  …{hi - lo - 7} omitted…")
            continue
        mark = "EDIT " if c["edit"] else ("CHG " if c["change"] else "")
        res = ("ERR " if c["err"] else "ok ") + short(c["out"], 34)
        rows.append(f"#{c['ord']} {mark}{short(c['tool'], 14)}: {short(c['args'], 52)} -> {res}")
    return "\n".join(rows)


def view_b(calls, lo, hi, members):
    inside = calls[lo - 1: hi]
    rep = " / ".join(f"{'E' if c['err'] else 'ok'}:{short(c['out'], 40)}" for c in (members[:2] + members[-1:]))
    others = sorted({short(c['tool'] + ': ' + c['args'], 40) for c in inside if c not in members})[:4]
    after = calls[hi: hi + 2]
    return (f"REPEAT {short(members[0]['tool'] + ': ' + members[0]['args'], 90)} x{len(members)}, "
            f"{len({c['ohash'] for c in members})} distinct outputs: {rep}\n"
            f"OTHER ({len(inside) - len(members)}): " + (" | ".join(others) or "none") +
            f"; edits={sum(c['edit'] for c in inside)}\n"
            "AFTER: " + (" | ".join(short(c['tool'] + ': ' + c['args'], 45) + (' E' if c['err'] else ' ok') for c in after) or "session ends"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--red", default="/tmp/swe/redacted")
    ap.add_argument("--out", default="/tmp/swe/label")
    ap.add_argument("--sample", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "sample.json"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    sample = json.load(open(a.sample))["sessions"]
    sessions, cands, skipped = {}, [], []
    for s in sample:
        p = os.path.join(a.red, s["session_id"] + ".jsonl")
        if not os.path.exists(p):
            continue
        calls = extract(p)
        if len(calls) < 10:
            skipped.append({"session_id": s["session_id"], "tool": s["tool"], "pool": s["pool"], "tool_calls": len(calls)})
            continue
        found = []
        for k, m in runs(calls, lambda c: c["sig"]):
            found.append(("C1_same_call", m))
        for k, m in runs(calls, lambda c: c["esig"]):
            found.append(("C2_same_error", m))
        for c in calls:
            if c["tool"] in SHELL_TOOLS | {"Bash"} and PROMPT_END.search(c["out"][-300:] if c["out"] else ""):
                found.append(("C3_prompt", [c]))
        # merge overlapping windows
        found.sort(key=lambda x: x[1][0]["ord"])
        merged = []
        for kind, m in found:
            lo, hi = m[0]["ord"], m[-1]["ord"]
            if merged and lo <= merged[-1]["hi"]:
                merged[-1]["hi"] = max(merged[-1]["hi"], hi)
                merged[-1]["kinds"].add(kind)
                merged[-1]["members"].append((kind, m))
            else:
                merged.append({"lo": lo, "hi": hi, "kinds": {kind}, "members": [(kind, m)]})
        ts = [c["ts"] for c in calls if c["ts"]]
        max_rep = max(runs_any(calls), key=lambda x: len(x[1]), default=(None, []))
        err_counts = defaultdict(int)
        for c in calls:
            if c["esig"]:
                err_counts[c["esig"]] += 1
        sessions[s["session_id"]] = {
            "tool": s["tool"], "pool": s["pool"], "bin": s["bin"], "n_calls": len(calls),
            "first_ts": ts[0] if ts else None, "last_ts": ts[-1] if ts else None,
            "n_errors": sum(c["err"] for c in calls), "n_edits": sum(c["edit"] for c in calls),
            "max_identical_any_gap": len(max_rep[1]), "max_identical_call": short(max_rep[0] or "", 100),
            "max_same_error_total": max(err_counts.values(), default=0),
            "n_candidates": len(merged),
            "last_line": calls[-1]["rline"] or calls[-1]["line"],
        }
        for i, w in enumerate(merged):
            members = max((m for _, m in w["members"]), key=len)
            lo_c, hi_c = calls[w["lo"] - 1], calls[w["hi"] - 1]
            auto = None
            poll_n = len(members)
            if w["kinds"] == {"C1_same_call"} and is_poll(members[0]) and poll_n < 10 and w["hi"] < len(calls):
                nxt = calls[w["hi"]]
                auto = {"label": "HEALTHY", "rule": "R_poll_then_moves_on",
                        "justification": f"Polling primitive `{short(members[0]['tool'] + ': ' + members[0]['args'], 80)}` x{poll_n} "
                                         f"(last result '{short(members[-1]['out'], 50)}'), then the agent moves on to "
                                         f"`{short(nxt['tool'] + ': ' + nxt['args'], 60)}`: waiting on async work that resolved or was abandoned, not a loop."}
            if not auto and w["kinds"] == {"C1_same_call"}:
                diverse = [(len({c["ohash"] for c in m}), len(m), m) for _, m in w["members"]]
                if all(d * 2 >= n for d, n, _ in diverse):
                    d, n, m = max(diverse, key=lambda x: x[1])
                    auto = {"label": "HEALTHY", "rule": "R1b_outputs_change",
                            "justification": f"`{short(m[0]['tool'] + ': ' + m[0]['args'], 90)}` repeated {n}x but {d}/{n} normalized outputs differ "
                                             f"(e.g. '{short(m[0]['out'], 50)}' vs '{short(m[-1]['out'], 50)}'): state is changing between repeats."}
            cands.append({
                "cid": f"{s['session_id'][:12]}#{i}", "session_id": s["session_id"], "tool": s["tool"],
                "kinds": sorted(w["kinds"]), "ord_lo": w["lo"], "ord_hi": w["hi"],
                "start_line": lo_c["line"], "end_line": hi_c["rline"] or hi_c["line"],
                "view_a": view_a(calls, w["lo"], w["hi"]), "view_b": view_b(calls, w["lo"], w["hi"], members),
                "auto": auto,
            })
    json.dump({"sessions": sessions, "skipped_under_10_calls": skipped}, open(os.path.join(a.out, "sessions.json"), "w"), indent=1)
    json.dump(cands, open(os.path.join(a.out, "candidates.json"), "w"), indent=1)
    by_tool = defaultdict(int)
    for c in cands:
        by_tool[c["tool"]] += 1
    manual = defaultdict(int)
    for c in cands:
        if not c["auto"]:
            manual[c["tool"]] += 1
    print(f"manual_candidates={dict(manual)}")
    print(f"scored={len(sessions)} skipped<10={len(skipped)} candidates={len(cands)} by_tool={dict(by_tool)} "
          f"sessions_with_candidates={sum(1 for v in sessions.values() if v['n_candidates'])}")


POLL_SHELL = re.compile(r"^\W*(?:cmd|command)\W+(?:sleep\s+\d+\s*(?:&&|;)|gh\s+(?:pr\s+checks|run\s+(?:view|watch|list))|omx\s+team\s+status)")


def is_poll(c):
    t, a = c["tool"], c["args"] or ""
    if t in ("wait_agent", "wait", "await_agent"):
        return True
    if t == "write_stdin" and re.search(r'"chars"\s*:\s*""', a):
        return True
    if t == "write_stdin" and '"chars"' not in a:
        return True
    if t in ("exec", "js") and re.search(r"tools\.(?:write_stdin|wait)\b", a) and "exec_command" not in a:
        return True
    return bool(POLL_SHELL.search(a))


def runs_any(calls):
    by = defaultdict(list)
    for c in calls:
        by[c["sig"]].append(c)
    return list(by.items())


if __name__ == "__main__":
    main()
