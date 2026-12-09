"""Replay the independent approved batch against an archived pre-change source tree.

The input model and batch are taken from the post-change challenge run. This
runner never sends an approval manifest to the old implementation, which had
no approval feature. It records the old short-window false-positive count.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--old-source", type=Path, required=True)
    parser.add_argument("--post-run", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--expected-old-source-sha256", required=True)
    args = parser.parse_args()
    source = args.old_source.resolve()
    old_source = source / "baseline-engine" / "src" / "baseline_engine" / "baseline" / "dual_window.py"
    if hashlib.sha256(old_source.read_bytes()).hexdigest() != args.expected_old_source_sha256:
        raise ValueError("Archived pre-change dual-window source digest mismatch")
    sys.path[:0] = [str(source / "baseline-engine" / "src"), str(source)]
    from baseline_engine.baseline.baseline_engine import BaselineEngine
    from baseline_engine.baseline.dual_window import DualWindowMonitor
    from shared.contract.schemas import EventInput

    model = args.post_run / "frozen-model.json"
    digest = hashlib.sha256(model.read_bytes()).hexdigest()
    manifest = json.loads((args.post_run / "approved-batch.json").read_text(encoding="utf-8"))
    members = [EventInput.model_validate(item) for item in manifest["events"]]
    engine = BaselineEngine({}, dual_window=DualWindowMonitor.load(model, digest))
    start = datetime(2026, 12, 1, tzinfo=timezone.utc)
    for second in range(61):
        item = EventInput(event_id=f"approved-warm-{second}", project_id="challenge-a",
                          endpoint="responses.create", principal_id_hash="synthetic-subject",
                          timestamp=start + timedelta(seconds=second), model="synthetic-model", request_units=100)
        engine.decide(item, observed_at=second, persist_trace=False)
    results = []
    for item in members:
        decision = engine.decide(item, observed_at=61, persist_trace=False)
        results.append({"event_id": item.event_id, "decision": decision.decision.value,
                        "reason_codes": decision.reason_codes})
    summary = {"source_commit": "7cec25e50aa106757226a213f4c824cf81b9942f",
               "model_sha256": digest,
               "approval_input_sha256": hashlib.sha256((args.post_run / "approved-batch.json").read_bytes()).hexdigest(),
               "short_window_false_positives": sum("WINDOW_10S_ALERT" in row["reason_codes"] for row in results),
               "member_count": len(results), "predictions": results}
    args.output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"short_window_false_positives": summary["short_window_false_positives"],
                      "member_count": len(results)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
