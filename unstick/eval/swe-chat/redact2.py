#!/usr/bin/env python3
"""Stage 2 redaction: an independent second pass with Yelp detect-secrets over
text that Unstick's redactSecrets() has ALREADY processed (stage 1).

Every hit here is something Unstick's redaction left in place. Hits are masked
as [REDACTED_2ND:<plugin>] and counted per plugin and per tool. The secret value
itself is never printed or stored; the report keeps only plugin type, the JSON
key path tail, and an 8-char masked shape (e.g. 'sk-p****').

HexHighEntropyString is counted but not masked (it fires on git SHAs and
content hashes, which the detectors legitimately compare).
Usage: python redact2.py --in /tmp/swe/stage1 --out /tmp/swe/redacted
"""
import argparse, collections, json, os, re, sys
from multiprocessing import Pool
from detect_secrets.core.scan import scan_line
from detect_secrets.settings import transient_settings

PLUGINS = [
    "AWSKeyDetector", "ArtifactoryDetector", "AzureStorageKeyDetector", "BasicAuthDetector",
    "CloudantDetector", "DiscordBotTokenDetector", "GitHubTokenDetector", "GitLabTokenDetector",
    "IbmCloudIamDetector", "IbmCosHmacDetector", "JwtTokenDetector", "KeywordDetector",
    "MailchimpDetector", "NpmDetector", "OpenAIDetector", "PrivateKeyDetector", "PypiTokenDetector",
    "SendGridDetector", "SlackDetector", "SoftlayerDetector", "SquareOAuthDetector", "StripeDetector",
    "TelegramBotTokenDetector", "TwilioKeyDetector",
]
SETTINGS = {"plugins_used": [{"name": p} for p in PLUGINS]
            + [{"name": "Base64HighEntropyString", "limit": 4.5}, {"name": "HexHighEntropyString", "limit": 3.0}]}
NOT_MASKED = {"Hex High Entropy String"}
PREFILTER = re.compile(r"[A-Za-z0-9+/=_\-]{20,}|pass|secret|token|key|auth|pwd|BEGIN|://[^\s/]*:[^\s/]*@", re.I)


def mask_shape(v: str) -> str:
    return (v[:4] + "****") if len(v) > 8 else "****"


def scrub(value, path, stats, examples):
    if isinstance(value, str):
        if not PREFILTER.search(value):
            return value
        out_lines = []
        for line in value.split("\n"):
            if len(line) > 20000 or not PREFILTER.search(line):
                out_lines.append(line)
                continue
            for s in scan_line(line):
                sv = s.secret_value
                if not sv or "REDACTED" in sv or len(sv) < 6:
                    continue
                stats[s.type] += 1
                if len(examples[s.type]) < 15:
                    examples[s.type].append({"key": path[-1] if path else "", "shape": mask_shape(sv)})
                if s.type not in NOT_MASKED:
                    line = line.replace(sv, f"[REDACTED_2ND:{s.type.replace(' ', '_')}]")
            out_lines.append(line)
        return "\n".join(out_lines)
    if isinstance(value, list):
        return [scrub(x, path, stats, examples) for x in value]
    if isinstance(value, dict):
        return {k: scrub(x, path + [k], stats, examples) for k, x in value.items()}
    return value


def work(job):
    src, dst = job
    stats, examples = collections.Counter(), collections.defaultdict(list)
    with transient_settings(SETTINGS):
        with open(src) as f, open(dst, "w") as g:
            for line in f:
                if not line.strip():
                    continue
                g.write(json.dumps(scrub(json.loads(line), [], stats, examples)) + "\n")
    return os.path.basename(src)[:-6], dict(stats), dict(examples)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", default="/tmp/swe/stage1")
    ap.add_argument("--out", default="/tmp/swe/redacted")
    ap.add_argument("--sample", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "sample.json"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    tool_of = {s["session_id"]: s["tool"] for s in json.load(open(a.sample))["sessions"]}
    jobs = [(os.path.join(a.inp, f), os.path.join(a.out, f)) for f in sorted(os.listdir(a.inp)) if f.endswith(".jsonl")]
    by_plugin, by_tool, sessions_hit, examples = collections.Counter(), collections.defaultdict(collections.Counter), collections.Counter(), collections.defaultdict(list)
    per_session = {}
    with Pool(max(1, (os.cpu_count() or 2) - 1)) as p:
        for sid, stats, ex in p.imap_unordered(work, jobs):
            per_session[sid] = stats
            for k, v in stats.items():
                by_plugin[k] += v
                by_tool[tool_of.get(sid, "?")][k] += v
                sessions_hit[k] += 1
            for k, v in ex.items():
                examples[k].extend(v[: max(0, 15 - len(examples[k]))])
    report = {
        "scanner": "detect-secrets (Yelp), plugins: " + ", ".join(PLUGINS) + ", Base64HighEntropyString(4.5), HexHighEntropyString(3.0)",
        "sessions_scanned": len(jobs),
        "hits_missed_by_unstick_by_plugin": dict(by_plugin.most_common()),
        "sessions_with_hit_by_plugin": dict(sessions_hit),
        "hits_by_tool": {k: dict(v) for k, v in by_tool.items()},
        "masked_examples": dict(examples),
        "per_session": per_session,
    }
    json.dump(report, open(os.path.join(a.out, "redaction_report.json"), "w"), indent=1)
    print(json.dumps({k: report[k] for k in ["sessions_scanned", "hits_missed_by_unstick_by_plugin", "sessions_with_hit_by_plugin"]}, indent=1))


if __name__ == "__main__":
    main()
