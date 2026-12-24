from sqlalchemy import Column, Integer, JSON, UniqueConstraint, Index

from .base import Base, UserOwnedConfigMixin


class ReplaySavedConfig(UserOwnedConfigMixin, Base):
    __tablename__ = "replay_saved_configs"

    # id, name, description, created_at, updated_at from UserOwnedConfigMixin.
    # user_id redeclared without index=True: ix_replay_saved_configs_user_updated
    # leads with user_id and covers every lookup the single index served.
    user_id = Column(Integer, nullable=False)
    config = Column(JSON, nullable=False)

    __table_args__ = (
        UniqueConstraint('user_id', 'name', name='uq_user_replay_config'),
        # Config lists are ordered by updated_at; a prefix-only user_id index
        # forces a temp B-tree sort on every saved-config page load.
        Index('ix_replay_saved_configs_user_updated', 'user_id', 'updated_at'),
    )

    def to_dict(self):
        base = self._base_to_dict()
        base["config"] = self.config
        return base
