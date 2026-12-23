"""Foreign-key enforcement on SQLite runtime connections (DB-01).

SQLite defaults ``foreign_keys`` to OFF per connection, so every
``ForeignKey``/``ON DELETE CASCADE`` was decorative. ``db.database`` now sets
it in the connect event; these tests prove the pragma is effective and uses
the real chat models that rely on a DB-level cascade.
"""

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError

from db.database import _build_engine
from db.models import ChatConversation, ChatMessage

pytestmark = pytest.mark.unit


@pytest.fixture
def fk_engine(tmp_path):
    engine = _build_engine(f"sqlite:///{tmp_path / 'fk.db'}")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE parent (id INTEGER PRIMARY KEY)"
        )
        conn.exec_driver_sql(
            "CREATE TABLE child ("
            " id INTEGER PRIMARY KEY,"
            " parent_id INTEGER NOT NULL REFERENCES parent(id) ON DELETE CASCADE)"
        )
    yield engine
    engine.dispose()


def test_fk_violation_raises(fk_engine):
    with fk_engine.begin() as conn:
        conn.exec_driver_sql("INSERT INTO parent (id) VALUES (1)")
        conn.exec_driver_sql("INSERT INTO child (id, parent_id) VALUES (1, 1)")
        with pytest.raises(IntegrityError):
            conn.exec_driver_sql("INSERT INTO child (id, parent_id) VALUES (2, 999)")


def test_on_delete_cascade_works(fk_engine):
    with fk_engine.begin() as conn:
        conn.exec_driver_sql("INSERT INTO parent (id) VALUES (1)")
        conn.exec_driver_sql("INSERT INTO child (id, parent_id) VALUES (1, 1)")
        conn.exec_driver_sql("DELETE FROM parent WHERE id = 1")
        assert conn.exec_driver_sql("SELECT COUNT(*) FROM child").scalar() == 0


def test_chat_messages_cascade_and_orphan_rejected(fk_engine):
    ChatConversation.__table__.create(fk_engine)
    ChatMessage.__table__.create(fk_engine)

    with fk_engine.begin() as conn:
        conn.execute(
            ChatConversation.__table__.insert().values(
                id=1, uuid="conv-1", user_id=1, title="Test"
            )
        )
        conn.execute(
            ChatMessage.__table__.insert().values(
                id=1, uuid="msg-1", conversation_id=1, role="user", content="hi"
            )
        )

        # The FK the audit demonstrated as unenforced is now enforced.
        with pytest.raises(IntegrityError):
            conn.execute(
                ChatMessage.__table__.insert().values(
                    id=2, uuid="msg-2", conversation_id=99999, role="user", content="orphan"
                )
            )

        # ON DELETE CASCADE declared in the model/migration now runs in SQLite.
        conn.execute(ChatConversation.__table__.delete().where(ChatConversation.id == 1))
        assert conn.execute(sa.select(sa.func.count()).select_from(ChatMessage.__table__)).scalar() == 0
