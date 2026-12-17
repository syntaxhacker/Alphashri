# Market Recordings Archive

`scripts/archive_recordings.py` packs one day's recorded market-session files
into a compressed archive and uploads it to GitHub Releases.

## What it archives

For a given date it collects recorded JSON/JSONL session files under
`experiments/data/` matching that date (`*.json`, `*.jsonl`, `*.ndjson`) —
including `options_chain10s`, `options_chain10s_greeks`, `options_snapshots`,
`options_tape`, `nifty_chain10s`, `nifty_chain10s_greeks`,
`nifty_snapshots`, `nifty_tape`.

Each day produces two assets:

- `recordings-YYYY-MM-DD.tar.gz` — the compressed archive of that day's files
- `recordings-YYYY-MM-DD.manifest.json` — per-file size/line count and SHA-256,
  plus the archive SHA-256

Assets are attached to a monthly GitHub Release:

- Tag: `recordings-YYYY-MM`
- Title: `Market recordings YYYY-MM`

## Why it runs locally

Recordings live on the local machine, so GitHub-hosted Actions runners cannot
read them. The script runs locally and uploads via an authenticated `gh` CLI.
If the keyring is unavailable (for example under a user systemd service), put
`GH_TOKEN` or `GITHUB_TOKEN` in a local environment file such as
`/home/mysyntax/.config/alphashri-recordings.env` (`chmod 600`); that file is
not committed.

## Usage

Run with the project virtualenv from the repo root:

```bash
# Preview one date without uploading
./.venv/bin/python scripts/archive_recordings.py --date 2026-12-17 --dry-run

# Archive today's recordings
./.venv/bin/python scripts/archive_recordings.py --date today

# Backfill every date with recordings
./.venv/bin/python scripts/archive_recordings.py --all-dates

# Re-upload and replace an existing day's assets
./.venv/bin/python scripts/archive_recordings.py --date 2026-12-17 --force
```

Other flags: `--repo` (override target repository) and `--out-dir` (override
working output directory).

Backfill note: recordings currently total roughly 17 GB uncompressed, so
`--all-dates` will take time and produce large compressed archives.

## Idempotency and safety

- Existing release assets are skipped unless `--force` is passed.
- Source recordings are never modified or deleted.
- A date with no matching files exits `0` as a no-op.
- Recordings stay gitignored under `experiments/data/` and raw JSON must
  never be committed (17 GB total, GitHub's 100 MB per-file limit; LFS is not
  suitable for this).

## Automation (systemd user timer)

Unit files live at:

- `scripts/systemd/alphashri-recordings-archive.service`
- `scripts/systemd/alphashri-recordings-archive.timer`

The timer runs daily at 16:45 IST. Install with:

```bash
mkdir -p ~/.config/systemd/user
cp scripts/systemd/alphashri-recordings-archive.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now alphashri-recordings-archive.timer
```

Optionally supply credentials through the environment file at
`/home/mysyntax/.config/alphashri-recordings.env` (chmod 600).
