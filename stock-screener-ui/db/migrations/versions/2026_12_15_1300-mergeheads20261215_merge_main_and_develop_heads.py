"""merge main and develop heads (didx1a2b3c4d5e + sisc1a2b3c4d5e)

Merge-only revision stitching the two heads created when ``main`` and
``develop`` diverged at ``ntf1a2b3c4d5e``:

- develop: ``ntf1a2b3c4d5e`` -> ``sci1a2b3c4d5e`` (add
  ``strategy_configs.scan_interval_secs``) -> ``didx1a2b3c4d5e``
  (pattern_hits dedupe index)
- main: ``ntf1a2b3c4d5e`` -> ``sisc1a2b3c4d5e`` (add
  ``strategy_configs.scan_interval_secs``)

Both branches added ``scan_interval_secs``; both upgrades are guarded
(idempotent) so running them in either branch order is safe. This
revision makes no schema changes — it only joins the two heads so
``alembic upgrade head`` resolves to a single head again.

Revision ID: mergeheads20261215
Revises: didx1a2b3c4d5e, sisc1a2b3c4d5e
Create Date: 2026-12-15 13:00:00.000000
"""


revision = 'mergeheads20261215'
down_revision = ('didx1a2b3c4d5e', 'sisc1a2b3c4d5e')
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
