# Database operations: pragmas, migrations, backup and restore

SQLite is the runtime database. This page documents the settings the app
applies, how migrations behave, and the tested recovery path.

## Runtime pragmas (`db/database.py`)

Every new connection gets `SQLITE_PRAGMAS`:

| Pragma | Value | Why |
|---|---|---|
| `foreign_keys` | `ON` | SQLite defaults to OFF; without it every FK and `ON DELETE CASCADE` is decorative. The connect hook runs outside a transaction, where the pragma takes effect. |
| `journal_mode` | `WAL` | Readers keep the last committed snapshot while a writer commits. |
| `busy_timeout` | 30 s (`SQLITE_BUSY_TIMEOUT_MS`) | A writer queued behind a long transaction waits instead of failing with "database is locked". |
| `synchronous` | `NORMAL` | Standard WAL pairing: can lose the last transaction on an OS crash, never corrupts the file. |
| `cache_size` | `-8192` (8 MB) | Bounded per connection at the tuned pool ceiling. |
| `wal_autocheckpoint` | 1000 pages (`SQLITE_WAL_AUTOCHECKPOINT_PAGES`) | Keeps the WAL near 4 MB in steady state. |
| `journal_size_limit` | 64 MB (`SQLITE_JOURNAL_SIZE_LIMIT_MB`) | Caps rollback journals left by VACUUM/DDL. |

A throttled `PRAGMA wal_checkpoint(PASSIVE)` also runs on pool checkin every
5 minutes (`SQLITE_WAL_CHECKPOINT_INTERVAL_SEC`, 0 disables). PASSIVE never
blocks; use `python -m db.maintenance --checkpoint truncate` in a quiet window
to actually shrink the WAL.

The Alembic connection is the exception: `db/migrations/env.py` turns
`foreign_keys` **OFF** for migrations. SQLite batch migrations rebuild tables
by copying rows, and legacy orphan rows or stale child tables make that copy
fail; the pragma cannot be changed inside a transaction anyway. Runtime
connections still get `ON`.

## Running migrations

- `init_db()` runs `alembic upgrade head` at API startup unless `SKIP_ALEMBIC`.
- Upgrades are serialized across processes with an advisory file lock
  (`<database>.migrate.lock`, `fcntl.flock`). The current revision is read
  after the lock is held, so a second process that waited simply sees the
  finished chain and applies nothing. In-memory and non-SQLite URLs run
  without the lock.
- `scripts/validate_migrations.py` checks the revision graph: every parent
  exists, one head, merge revisions allowed, no cycles or unreachable
  revisions. It warns about legacy filename-shaped revision ids (history
  cannot be renamed; new revisions must use opaque ids).
- CI builds the schema with `Base.metadata.create_all()` under `SKIP_ALEMBIC`,
  so `tests/test_migration_model_drift_gate.py` is the gate that keeps the
  Alembic chain equal to the models.

### SQLite DDL is not transactional

Alembic prints "Will assume non-transactional DDL" on SQLite: a migration
that fails halfway can leave earlier `CREATE`/`ALTER` statements committed
while `alembic_version` still points at the previous revision, and the replay
then fails on "table already exists". Guarded revisions
(`table_exists`/`column_exists`) are written to be replayable, but do not rely
on rollback. The runbook:

1. Stop the API and any bot/script writers.
2. Restore the pre-upgrade backup (below) - do not hand-edit the half-migrated DB.
3. Fix the revision (make every statement guarded/idempotent).
4. Re-run `alembic upgrade head` and verify with `alembic check`.

## Backup

- Automatic: `db_backup_task()` in the API lifespan writes one consistent
  snapshot per day (SQLite online backup API) to `backups/db/`, then prunes
  copies older than `DB_BACKUP_RETENTION_DAYS` (default 7).
- Manual: `python scripts/backup_db.py` (also `--db`, `--backup-dir`,
  `--retention-days`, `--skip-if-today`, `--quiet`).
- Backups live on the same disk as the database by default. Ship a copy
  off-machine (object storage, another host) or a container loss takes both.

## Restore (tested)

`scripts/restore_db.py` restores a backup written by `backup_db.py`:

```bash
# 1. Verify the backup only (no write happens without --yes)
python scripts/restore_db.py backups/db/alphashri_20261223_120000.db

# 2. Stop the API and bots, then restore
python scripts/restore_db.py backups/db/alphashri_20261223_120000.db --yes
```

What it does: `PRAGMA integrity_check` on the backup (read-only), refuses to
run while a writer holds the database (`BEGIN IMMEDIATE`), takes a fresh
pre-restore snapshot under `backups/db/pre-restore/`, copies to a temp file
and `os.replace()`s it into place, removes the stale `-wal`/`-shm` sidecars,
then re-checks integrity and reports whether `alembic_version` survived (a DB
without it will replay every migration).

### Restore drill

Run this against a scratch copy, not the live DB:

```bash
cp backups/db/alphashri_<ts>.db /workspaces/restore-drill.db
python scripts/restore_db.py backups/db/alphashri_<ts>.db \
  --db /workspaces/restore-drill.db --yes
sqlite3 /workspaces/restore-drill.db "PRAGMA integrity_check; SELECT version_num FROM alembic_version;"
```

A backup you have never restored is only a hypothesis.
