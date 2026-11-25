#!/usr/bin/env python3
"""Builds the labelling copy: stage-1 output (Unstick's redactSecrets already applied)
PLUS a restricted second pass. Only these detectors mask: private key, AWS key, basic
auth, IBM Cloud IAM and secret keyword. The Base64/Hex high-entropy detectors are NOT
applied, so commands, paths and error messages stay readable.

Private-key hits are masked through the END line (or the end of the string), because
detect-secrets only reports the BEGIN line and would otherwise leave the key body.
No secret value is printed or stored; the report keeps types, counts, key-path tails
and structural shape tags only.
Usage: python labelling_copy.py --in /tmp/swe/stage1 --out /tmp/swe/labelling
"""
import argparse, collections, json, os, re
from multiprocessing import Pool
from detect_secrets.core.scan import scan_line
from detect_secrets.settings import transient_settings

PLUGINS = ["AWSKeyDetector", "BasicAuthDetector", "IbmCloudIamDetector", "KeywordDetector", "PrivateKeyDetector"]
SETTINGS = {"plugins_used": [{"name": p} for p in PLUGINS]}
PREFILTER = re.compile(r"pass|secret|token|key|auth|pwd|BEGIN|AKIA|ASIA|://[^\s/]*:[^\s/]*@", re.I)
PRIVATE_BLOCK = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*$)")
PLACEHOLDER_PW = {"pass", "password", "passwd", "pwd", "secret", "xxx", "xxxx", "user", "changeme", "example", "test", "token", "***", "****", "<password>", "$password"}


def shape_private(s):
    m = re.search(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", s)
    after = s[m.end():] if m else ""
    tags = []
    tags.append("full_block" if "-----END " in after else "begin_only_no_end_in_string")
    body = re.split(r"-----END ", after)[0]
    if "\\n" in body:
        tags.append("literal_backslash_n_in_body")
    if "\n" in body.strip("\n"):
        tags.append("real_newlines_in_body")
    if len(body.strip()) < 40:
        tags.append("body_missing_or_short")
    return tags


def scrub(value, path, rec):
    if isinstance(value, str):
        if not PREFILTER.search(value):
            return value
        if "PRIVATE KEY-----" in value:
            out, last = [], 0
            for m in re.finditer(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", value):
                if m.start() < last:
                    continue
                tail = re.sub(r"\\n|\s", "", value[m.end():m.end() + 400])
                has_body = bool(re.match(r"[A-Za-z0-9+/=]{40,}", tail))
                rec["Private_Key"].append({"key": path[-1] if path else "", "shape": shape_private(value[m.start():]) + ["body_masked" if has_body else "header_only_masked"]})
                out.append(value[last:m.start()])
                out.append("[REDACTED_2ND:Private_Key]")
                if has_body:
                    end = re.compile(r"-----END [A-Z0-9 ]*PRIVATE KEY-----").search(value, m.end())
                    last = end.end() if end else len(value)
                else:
                    last = m.end()
            out.append(value[last:])
            value = "".join(out)
        out_lines = []
        for line in value.split("\n"):
            if len(line) > 20000 or not PREFILTER.search(line):
                out_lines.append(line)
                continue
            for s in scan_line(line):
                sv = s.secret_value
                if not sv or "REDACTED" in sv or len(sv) < 6 or s.type == "Private Key":
                    continue
                t = s.type.replace(" ", "_")
                info = {"key": path[-1] if path else ""}
                if s.type == "AWS Access Key":
                    info["shape"] = sv[:4] + "…len%d" % len(sv)
                elif s.type == "Basic Auth Credentials":
                    m = re.search(r"([a-z][a-z0-9+.-]*)://([^:/@\s]*):([^@\s]*)@", line, re.I)
                    info["shape"] = "scheme=%s,placeholder_password=%s" % (m.group(1).lower() if m else "?", bool(m and m.group(3).lower() in PLACEHOLDER_PW))
                rec[t].append(info)
                line = line.replace(sv, f"[REDACTED_2ND:{t}]")
            out_lines.append(line)
        return "\n".join(out_lines)
    if isinstance(value, list):
        return [scrub(x, path, rec) for x in value]
    if isinstance(value, dict):
        return {k: scrub(x, path + [k], rec) for k, x in value.items()}
    return value


def work(job):
    src, dst = job
    rec = collections.defaultdict(list)
    with transient_settings(SETTINGS):
        with open(src) as f, open(dst, "w") as g:
            for line in f:
                if line.strip():
                    g.write(json.dumps(scrub(json.loads(line), [], rec)) + "\n")
    return os.path.basename(src)[:-6], dict(rec)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", default="/tmp/swe/stage1")
    ap.add_argument("--out", default="/tmp/swe/labelling")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    jobs = [(os.path.join(a.inp, f), os.path.join(a.out, f)) for f in sorted(os.listdir(a.inp)) if f.endswith(".jsonl")]
    per_session = {}
    done = 0
    with Pool(max(1, (os.cpu_count() or 2) - 1)) as p:
        for sid, rec in p.imap_unordered(work, jobs):
            per_session[sid] = {k: len(v) for k, v in rec.items()}
            per_session[sid]["_detail"] = rec
            done += 1
            with open("/tmp/swe/labelling-progress.log", "w") as lg:
                lg.write(f"scanned {done}/{len(jobs)}\n")
    totals, sess = collections.Counter(), collections.Counter()
    shapes = collections.defaultdict(collections.Counter)
    for sid, r in per_session.items():
        for t, d in r["_detail"].items():
            totals[t] += len(d)
            sess[t] += 1
            for x in d:
                if "shape" in x:
                    shapes[t][json.dumps(x["shape"]) if isinstance(x["shape"], list) else x["shape"]] += 1
    report = {"sessions": len(jobs), "masked_occurrences": dict(totals), "sessions_with_hit": dict(sess),
              "shapes": {t: dict(c) for t, c in shapes.items()}, "per_session": per_session}
    json.dump(report, open(os.path.join(a.out, "labelling_copy_report.json"), "w"), indent=1)
    print(json.dumps({k: report[k] for k in ["sessions", "masked_occurrences", "sessions_with_hit"]}, indent=1))


if __name__ == "__main__":
    main()
