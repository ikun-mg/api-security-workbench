"""Independent, disposable project-2 dual-window challenge runner.

Run with a Python 3.13 environment containing project-2's declared dependencies.
The opponent checkout is imported read-only; outputs go to a caller-owned folder.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from secrets import token_urlsafe
from unittest.mock import patch


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project2-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--expected-commit", required=True)
    parser.add_argument("--batch-prefix", default="approved")
    args = parser.parse_args()
    root = args.project2_root.resolve()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    sys.path[:0] = [str(root / "baseline-engine" / "src"), str(root)]
    from baseline_engine.baseline import dual_window
    from baseline_engine.baseline.baseline_engine import BaselineEngine
    from baseline_engine.baseline.dual_window_approval import BatchApproval
    from shared.contract.schemas import EventInput

    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    if commit != args.expected_commit:
        raise ValueError(f"Opponent checkout does not match frozen commit: {commit}")
    if subprocess.check_output(["git", "status", "--porcelain"], cwd=root, text=True).strip():
        raise ValueError("Opponent checkout has uncommitted changes")
    start = datetime(2026, 12, 1, tzinfo=timezone.utc)

    def event(identifier: str, at: float, project: str = "challenge-a", endpoint: str = "responses.create", units: int = 100) -> EventInput:
        return EventInput(event_id=identifier, project_id=project, endpoint=endpoint,
                          principal_id_hash="synthetic-subject", timestamp=start + timedelta(seconds=at),
                          model="synthetic-model", request_units=units)

    training = b"".join(
        event(f"train-{project}-{endpoint}-{second}", second, project, endpoint).model_dump_json().encode() + b"\n"
        for project, endpoint in (("challenge-a", "responses.create"), ("challenge-a", "responses.get"),
                                  ("challenge-b", "responses.create"))
        for second in range(90)
    )
    model = dual_window.fit(training)
    model_path = output / "frozen-model.json"
    model_path.write_bytes(model)
    model_hash = sha(model)
    rows: list[dict] = []
    cases: list[dict] = []

    def engine(approvals=None):
        return BaselineEngine({}, dual_window=dual_window.DualWindowMonitor.load(model_path, model_hash, approvals=approvals))

    def send(subject: str, instance, identifier: str, receipt: float, *, event_time: float | None = None,
             project: str = "challenge-a", endpoint: str = "responses.create", units: int = 100):
        item = event(identifier, receipt if event_time is None else event_time, project, endpoint, units)
        result = instance.decide(item, observed_at=receipt, persist_trace=False)
        rows.append({"case": subject, "event": item.model_dump(mode="json"),
                     "prediction": result.model_dump(mode="json")})
        return result

    def markers(result) -> set[str]:
        return {code for code in result.reason_codes if code in {"WINDOW_10S_ALERT", "WINDOW_60S_ALERT"}}

    def check(name: str, observed, expected):
        passed = observed == expected
        cases.append({"case": name, "passed": passed, "observed": sorted(observed) if isinstance(observed, set) else observed,
                      "expected": sorted(expected) if isinstance(expected, set) else expected})

    # Each scenario gets a fresh runtime and event IDs. The model is fixed above.
    a = engine()
    for second in range(61):
        last = send("P2-CHAL-01", a, f"short-{second}", second)
    for extra in range(5):
        last = send("P2-CHAL-01", a, f"short-extra-{extra}", 60)
    check("P2-CHAL-01", markers(last), {"WINDOW_10S_ALERT"})

    a = engine()
    for second in range(61):
        last = send("P2-CHAL-02", a, f"long-{second}", second)
        if second == 25:
            for extra in range(14):
                last = send("P2-CHAL-02", a, f"long-extra-{extra}", second)
    check("P2-CHAL-02", markers(last), {"WINDOW_60S_ALERT"})

    a = engine()
    for second in range(61):
        last = send("P2-CHAL-03", a, f"both-{second}", second)
    for extra in range(15):
        last = send("P2-CHAL-03", a, f"both-extra-{extra}", 60)
    check("P2-CHAL-03", markers(last), {"WINDOW_10S_ALERT", "WINDOW_60S_ALERT"})

    a = engine()
    for second in range(61):
        last = send("P2-CHAL-04-normal", a, f"normal-{second}", second)
    check("P2-CHAL-04-normal", markers(last), set())
    approved = [event(f"{args.batch_prefix}-{index}", 61) for index in range(18)]
    now = datetime.now(timezone.utc)
    approval_raw = json.dumps({"schema_version": "dual-window-batch-approval-v1",
                               "valid_from": (now - timedelta(minutes=2)).isoformat(),
                               "expires_at": (now + timedelta(minutes=10)).isoformat(),
                               "events": [item.model_dump(mode="json") for item in approved]}, separators=(",", ":")).encode()
    approval_path = output / "approved-batch.json"
    approval_path.write_bytes(approval_raw)
    approval = BatchApproval.load(approval_path, sha(approval_raw))
    a = engine(approval)
    for second in range(61):
        send("P2-CHAL-04-approved", a, f"approved-warm-{second}", second)
    approved_results = []
    for item in approved:
        result = a.decide(item, observed_at=61, persist_trace=False)
        rows.append({"case": "P2-CHAL-04-approved", "event": item.model_dump(mode="json"),
                     "prediction": result.model_dump(mode="json")})
        approved_results.append(result)
    check("P2-CHAL-04-approved-short-fp", sum("WINDOW_10S_ALERT" in item.reason_codes for item in approved_results), 0)
    check("P2-CHAL-04-approved-marker", all("WINDOW_10S_BATCH_APPROVED" in item.reason_codes for item in approved_results), True)
    # The business label is normal for the entire approved batch. A long-window
    # alarm remains a false positive even when the short-window fix works.
    check("P2-CHAL-04-approved-overall-fp", sum(
        any(code in item.reason_codes for code in ("WINDOW_10S_ALERT", "WINDOW_60S_ALERT"))
        for item in approved_results), 0)

    a = engine()
    for second in range(61):
        send("P2-CHAL-05", a, f"scope-base-{second}", second)
    for extra in range(10):
        send("P2-CHAL-05", a, f"scope-spike-{extra}", 60)
    other_endpoint = send("P2-CHAL-05", a, "other-endpoint", 60, endpoint="responses.get")
    other_project = send("P2-CHAL-05", a, "other-project", 60, project="challenge-b")
    check("P2-CHAL-05-endpoint", other_endpoint.reason_codes,
          ["COLD_START", "WINDOW_10S_WARMUP", "WINDOW_60S_WARMUP"])
    check("P2-CHAL-05-project", other_project.reason_codes,
          ["COLD_START", "WINDOW_10S_WARMUP", "WINDOW_60S_WARMUP"])

    a = engine()
    first = send("P2-CHAL-06", a, "edge-first", 0)
    check("P2-CHAL-06-cold", first.reason_codes, ["COLD_START", "WINDOW_10S_WARMUP", "WINDOW_60S_WARMUP"])
    for second in range(1, 11):
        last = send("P2-CHAL-06", a, f"edge-{second}", second)
    check("P2-CHAL-06-10s-boundary", last.reason_codes, ["WINDOW_60S_WARMUP"])
    duplicate = send("P2-CHAL-06", a, "edge-10", 10)
    check("P2-CHAL-06-duplicate", duplicate.reason_codes, ["DUPLICATE_DELIVERY"])
    for second in range(11, 61):
        last = send("P2-CHAL-06", a, f"edge-{second}", second)
    check("P2-CHAL-06-60s-ready", "WINDOW_60S_WARMUP" in last.reason_codes, False)
    late = send("P2-CHAL-06", a, "late-event-time", 61, event_time=1)
    check("P2-CHAL-06-late-arrival-clock", "WINDOW_60S_WARMUP" in late.reason_codes, False)
    a.reset_state()
    restarted = send("P2-CHAL-06", a, "after-reset", 62)
    check("P2-CHAL-06-restart", restarted.reason_codes,
          ["COLD_START", "WINDOW_10S_WARMUP", "WINDOW_60S_WARMUP"])

    # Exercise the actual protected HTTP app and durable Trace path with a new SQLite DB.
    from fastapi.testclient import TestClient
    from baseline_engine.app import create_app
    from baseline_engine.db.connection import init_db
    from baseline_engine.project_access import grant

    db = output / "challenge.sqlite3"
    init_db(str(db))
    credentials = {}
    for name, project, role in (("decide", "challenge-a", "decide"),
                                ("trace", "challenge-a", "trace"),
                                ("foreign", "challenge-b", "trace")):
        secret = token_urlsafe(32)
        grant(str(db), project, role, secret, 600)
        credentials[name] = {"Authorization": f"Bearer {secret}"}
    a = BaselineEngine({}, db_path=str(db), dual_window=dual_window.DualWindowMonitor.load(model_path, model_hash))
    app = create_app(a, str(db), project_auth=True)
    clock = {"second": 0}
    with patch("baseline_engine.baseline.baseline_engine.monotonic_ns", side_effect=lambda: clock["second"] * 10**9):
        with TestClient(app) as client:
            payload = event("http-no-auth", 0).model_dump(mode="json")
            check("P2-HTTP-unauthorized", client.post("/v1/decide", json=payload).status_code, 401)
            foreign = event("http-foreign", 0, project="challenge-b").model_dump(mode="json")
            check("P2-HTTP-cross-project", client.post("/v1/decide", json=foreign, headers=credentials["decide"]).status_code, 403)
            for second in range(61):
                clock["second"] = second
                response = client.post("/v1/decide", json=event(f"http-base-{second}", second).model_dump(mode="json"), headers=credentials["decide"])
                if response.status_code != 200:
                    raise RuntimeError(f"HTTP baseline request failed at {second}: {response.status_code}")
            for extra in range(15):
                response = client.post("/v1/decide", json=event(f"http-extra-{extra}", 60).model_dump(mode="json"), headers=credentials["decide"])
            actual = response.json()
            rows.append({"case": "P2-HTTP-dual-and-trace", "event": event("http-extra-14", 60).model_dump(mode="json"),
                         "prediction": actual})
            check("P2-HTTP-dual", set(actual["reason_codes"]) & {"WINDOW_10S_ALERT", "WINDOW_60S_ALERT"},
                  {"WINDOW_10S_ALERT", "WINDOW_60S_ALERT"})
            path = f"/v1/trace/{actual['trace_id']}"
            own_trace = client.get(path, headers=credentials["trace"])
            check("P2-HTTP-trace-status", own_trace.status_code, 200)
            if own_trace.status_code == 200:
                (output / "http-trace.json").write_text(json.dumps(own_trace.json(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                check("P2-HTTP-trace-parity", own_trace.json()["reason_codes"], actual["reason_codes"])
            check("P2-HTTP-trace-isolation", client.get(path, headers=credentials["foreign"]).status_code, 404)

    predictions = output / "predictions.jsonl"
    predictions.write_text("".join(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n" for row in rows), encoding="utf-8")
    summary = {"opponent_commit": commit, "model_sha256": model_hash, "training_sha256": sha(training),
               "approval_sha256": sha(approval_raw), "predictions_sha256": sha(predictions.read_bytes()),
               "python": sys.version.split()[0], "cases": cases,
               "passed": sum(case["passed"] for case in cases), "total": len(cases)}
    (output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(output), "passed": summary["passed"], "total": summary["total"],
                      "failures": [case for case in cases if not case["passed"]]}, ensure_ascii=False))
    return 0 if summary["passed"] == summary["total"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
