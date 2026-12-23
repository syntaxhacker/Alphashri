"""sweep orphan rows before SQLite foreign-key enforcement

``db.database`` now sets ``PRAGMA foreign_keys=ON`` on every connection.
SQLite does not validate existing rows when the pragma is enabled, so a
database written while FKs were off can still hold orphans that later fail
on UPDATE or on a batch table rebuild. This one-off revision cleans them:

* an orphaned FK whose columns are all nullable is **repaired** (set NULL);
* an orphaned row with a NOT NULL FK is **deleted**, except in ``PROTECTED``
  history/config tables, which are only reported for a human to resolve;
* the sweep repeats until stable (a repair/delete can orphan more rows) and
  every action is logged with its row count.

Downgrade is intentionally a no-op: removed/rewritten rows cannot be
restored, and the sweep is a no-op on a clean database anyway.

Revision ID: fk1a2b3c4d5e
Revises: tcidx1a2b3c4d5e
Create Date: 2026-12-23 12:00:00.000000
"""
import logging

import sqlalchemy as sa
from alembic import op


revision = 'fk1a2b3c4d5e'
down_revision = 'tcidx1a2b3c4d5e'
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

# Rows in these tables are history/config owned by a user or bot: deleting an
# orphan could destroy real trade history or an open position, so they are
# reported, never deleted. Nullable FK columns there are still repaired.
PROTECTED = frozenset({
    "backtest_results",
    "bot_configs",
    "option_paper_positions",
    "positions",
    "strategy_configs",
    "trades",
})

MAX_PASSES = 10


def _identifier(preparer, name: str) -> str:
    return preparer.quote(name)


def _fk_specs(bind) -> list[tuple[str, str, tuple[str, ...], tuple[str, ...]]]:
    """(child table, parent table, child columns, parent columns) for every FK."""
    inspector = sa.inspect(bind)
    specs = []
    for table in inspector.get_table_names():
        if table == "alembic_version":
            continue
        for fk in inspector.get_foreign_keys(table):
            parent = fk.get("referred_table")
            columns = tuple(fk.get("constrained_columns") or ())
            referred = tuple(fk.get("referred_columns") or ())
            if not parent or not columns or len(columns) != len(referred):
                continue
            specs.append((table, parent, columns, referred))
    return specs


def _nullable_columns(bind) -> dict[tuple[str, str], bool]:
    inspector = sa.inspect(bind)
    nullable = {}
    for table in inspector.get_table_names():
        pk = set(inspector.get_pk_constraint(table).get("constrained_columns") or ())
        for column in inspector.get_columns(table):
            name = column["name"]
            # A PK column is NOT NULL even when SQLite's table_info reports 0.
            nullable[(table, name)] = bool(column.get("nullable", True)) and name not in pk
    return nullable


def _orphan_where(child, parent, columns, referred, preparer) -> str:
    child_q = _identifier(preparer, child)
    parent_q = _identifier(preparer, parent)
    # A composite FK is satisfied when any column is NULL (MATCH SIMPLE).
    non_null = " AND ".join(
        f"{child_q}.{_identifier(preparer, column)} IS NOT NULL" for column in columns
    )
    match = " AND ".join(
        f"p.{_identifier(preparer, ref)} = {child_q}.{_identifier(preparer, column)}"
        for column, ref in zip(columns, referred)
    )
    return f"{non_null} AND NOT EXISTS (SELECT 1 FROM {parent_q} AS p WHERE {match})"


def _count(bind, child, where, preparer) -> int:
    sql = f"SELECT COUNT(*) FROM {_identifier(preparer, child)} WHERE {where}"
    return int(bind.execute(sa.text(sql)).scalar() or 0)


def _repair(bind, child, columns, where, preparer) -> int:
    assignments = ", ".join(
        f"{_identifier(preparer, column)} = NULL" for column in columns
    )
    sql = f"UPDATE {_identifier(preparer, child)} SET {assignments} WHERE {where}"
    return int(bind.execute(sa.text(sql)).rowcount or 0)


def _delete(bind, child, where, preparer) -> int:
    sql = f"DELETE FROM {_identifier(preparer, child)} WHERE {where}"
    return int(bind.execute(sa.text(sql)).rowcount or 0)


def _sweep(bind) -> dict[str, dict[tuple[str, str], int]]:
    """Clean orphans to a fixed point; returns per-FK repaired/deleted/kept counts."""
    preparer = bind.dialect.identifier_preparer
    specs = _fk_specs(bind)
    nullable = _nullable_columns(bind)
    repaired: dict[tuple[str, str], int] = {}
    deleted: dict[tuple[str, str], int] = {}

    for _ in range(MAX_PASSES):
        changed = False
        for child, parent, columns, referred in specs:
            where = _orphan_where(child, parent, columns, referred, preparer)
            if not _count(bind, child, where, preparer):
                continue
            key = (child, parent)
            if all(nullable.get((child, column), False) for column in columns):
                repaired[key] = repaired.get(key, 0) + _repair(
                    bind, child, columns, where, preparer
                )
                changed = True
            elif child in PROTECTED:
                continue
            else:
                deleted[key] = deleted.get(key, 0) + _delete(bind, child, where, preparer)
                changed = True
        if not changed:
            break

    kept: dict[tuple[str, str], int] = {}
    for child, parent, columns, referred in specs:
        where = _orphan_where(child, parent, columns, referred, preparer)
        remaining = _count(bind, child, where, preparer)
        if remaining:
            kept[(child, parent)] = remaining
    return {"repaired": repaired, "deleted": deleted, "kept": kept}


def upgrade() -> None:
    result = _sweep(op.get_bind())
    for (child, parent), count in sorted(result["repaired"].items()):
        log.warning(
            "orphan sweep: repaired %d row(s) %s -> %s (FK columns set NULL)",
            count, child, parent,
        )
    for (child, parent), count in sorted(result["deleted"].items()):
        log.warning("orphan sweep: deleted %d row(s) %s -> %s", count, child, parent)
    for (child, parent), count in sorted(result["kept"].items()):
        log.warning(
            "orphan sweep: LEFT %d orphan row(s) %s -> %s "
            "(protected table; resolve manually)",
            count, child, parent,
        )
    if not any(result.values()):
        log.info("orphan sweep: no orphan rows found")


def downgrade() -> None:
    # Data cleanup cannot be undone; nothing to restore.
    pass
