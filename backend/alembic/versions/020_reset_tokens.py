"""password reset tokens (US-04)

Revision ID: 020_reset_tokens
Revises: 019_google_sign_in
Create Date: 2026-12-02 10:00:00.000000

What it changes
---------------
* Creates ``password_reset_tokens``: one row per emailed reset link. ``token_hash`` is
  the SHA-256 hex digest of the random token (the raw token is never stored), unique.
  ``used_at`` is set when the link is used; ``expires_at`` ends it otherwise. Rows go
  with their user (ON DELETE CASCADE). Index on ``user_id``.

Rollback (downgrade)
--------------------
Drops the table: every outstanding reset link stops working. Roll the application code
back first, because the forgot/reset password endpoints use this table.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "020_reset_tokens"
down_revision: str | None = "019_google_sign_in"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "password_reset_tokens",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash", name="uq_password_reset_tokens_token_hash"),
    )
    op.create_index(op.f("ix_password_reset_tokens_user_id"), "password_reset_tokens", ["user_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("ix_password_reset_tokens_user_id"), table_name="password_reset_tokens")
    op.drop_table("password_reset_tokens")
