"""backfill and default scan_interval_secs

Two migrations historically added ``strategy_configs.scan_interval_secs``
(``sci1a2b3c4d5e`` with ``server_default='5'``, ``sisc1a2b3c4d5e`` without),
so on an existing database whether old rows were backfilled depended on which
branch ran first. The model only carries a client-side ``default=5``, which
never touches existing rows - the runner could read ``None``.

This revision is the follow-up the audit asked for: backfill every NULL row,
install the server default so new inserts cannot regress, and leave history
alone (old revisions are never edited).

Revision ID: sif1a2b3c4d5e
Revises: ixhyg1a2b3c4d5e
"""

from alembic import op
import sqlalchemy as sa

revision = "sif1a2b3c4d5e"
down_revision = "ixhyg1a2b3c4d5e"
branch_labels = None
depends_on = None

_TABLE = "strategy_configs"
_COLUMN = "scan_interval_secs"
_DEFAULT = "5"


def _column(table: str, column: str):
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if table not in inspector.get_table_names():
        return None
    for col in inspector.get_columns(table):
        if col["name"] == column:
            return col
    return None


def upgrade() -> None:
    col = _column(_TABLE, _COLUMN)
    if col is None:
        op.add_column(
            _TABLE,
            sa.Column(_COLUMN, sa.Integer(), nullable=True, server_default=_DEFAULT),
        )
        return
    op.execute(
        sa.text(f"UPDATE {_TABLE} SET {_COLUMN} = {_DEFAULT} WHERE {_COLUMN} IS NULL")
    )
    with op.batch_alter_table(_TABLE) as batch:
        batch.alter_column(
            _COLUMN,
            existing_type=sa.Integer(),
            existing_nullable=True,
            server_default=_DEFAULT,
        )


def downgrade() -> None:
    # The backfilled values are left in place: dropping the default is the
    # reversible part, restoring NULLs would discard data.
    if _column(_TABLE, _COLUMN) is not None:
        with op.batch_alter_table(_TABLE) as batch:
            batch.alter_column(
                _COLUMN,
                existing_type=sa.Integer(),
                existing_nullable=True,
                server_default=None,
            )
