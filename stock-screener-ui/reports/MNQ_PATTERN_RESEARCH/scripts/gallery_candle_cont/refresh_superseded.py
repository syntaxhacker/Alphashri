"""Re-render superseded candle_/cont_ gallery PNGs with the current (fixed)
footer layout, in place, only where a real matching hit still exists.

The gallery directory is shared with other lanes; only files that match this
lane's ``candle_``/``cont_`` prefixes and are absent from the current manifest
are considered. Nothing is deleted.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import gallery as G

NAME_RE = re.compile(r"^(candle|cont)_(.+)_(5m|15m|30m|60m)_(\d{4}-\d{2}-\d{2})\.png$")


def main() -> None:
    cached = json.loads(G.CACHE.read_text())
    manifest = json.loads(G.MANIFEST.read_text())
    current = {Path(e["file"]).name for e in manifest["entries"] if e.get("file")}
    frames = {tf: G.load_bars(tf) for tf in G.TFS}

    done, skipped = [], []
    for path in sorted(G.OUT_DIR.glob("*.png")):
        m = NAME_RE.match(path.name)
        if not m or path.name in current:
            continue
        pid, tf, date = m.group(2), m.group(3), m.group(4)
        df = frames[tf]
        rows = []
        for row in cached.get(pid, {}).get(tf, []):
            end_ist = G.ist(df.index[row["end_pos"]])
            if end_ist.strftime("%Y-%m-%d") == date and row["start_pos"] >= 55:
                rows.append(row)
        if not rows:
            skipped.append(path.name)
            continue
        chosen = G.pick_exemplar(rows, df, len(df))
        if chosen is None:
            # near the data edge pick_exemplar refuses; keep the best real hit
            chosen = max(rows, key=lambda r: (r["confidence"], r["end_pos"]))
            chosen["status"] = G.status_at(df, G._HitView(chosen), chosen["end_pos"])
        if chosen is None:
            skipped.append(path.name)
            continue
        oc = G.outcome(df["close"].to_numpy(float), chosen["end_pos"], chosen["direction"])
        G.draw(df, chosen, oc, fname=path.name)
        done.append(path.name)

    print(f"refreshed {len(done)}")
    for f in done:
        print("  ok ", f)
    print(f"left untouched {len(skipped)}")
    for f in skipped:
        print("  skip", f)


if __name__ == "__main__":
    main()
