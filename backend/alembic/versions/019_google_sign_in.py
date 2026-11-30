"""google sign-in: users.google_sub, nullable password (T-75)

Revision ID: 019_google_sign_in
Revises: 018_group_settings_kinds
Create Date: 2026-11-30 10:00:00.000000

What it changes
---------------
* Adds ``users.google_sub`` (VARCHAR(255), NULL, unique index ``ix_users_google_sub``):
  the stable Google account id (the ID token's ``sub``) linked to a user.
* Makes ``users.hashed_password`` NULLABLE: a user created through "Continue with
  Google" has no password. Password login for such a user fails with the normal
  generic error; change-password answers 400.

Rollback (downgrade)
--------------------
Refuses (raises) while any user has no password, because ``hashed_password`` cannot
become NOT NULL again without inventing a password. Otherwise drops the index and the
column and makes ``hashed_password`` NOT NULL again. Roll the application code back
FIRST: T-75 code reads and writes ``google_sub``.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "019_google_sign_in"
down_revision: str | None = "018_group_settings_kinds"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("google_sub", sa.String(length=255), nullable=True))
    op.create_index(op.f("ix_users_google_sub"), "users", ["google_sub"], unique=True)
    op.alter_column("users", "hashed_password", existing_type=sa.String(length=255), nullable=True)


def downgrade() -> None:
    without_password = op.get_bind().execute(
        sa.text("SELECT count(*) FROM users WHERE hashed_password IS NULL")
    ).scalar_one()
    if without_password:
        raise RuntimeError(
            f"Cannot downgrade 019_google_sign_in: {without_password} user(s) sign in with Google "
            "only and have no password. Give them a password (or delete them) first."
        )
    op.alter_column("users", "hashed_password", existing_type=sa.String(length=255), nullable=False)
    op.drop_index(op.f("ix_users_google_sub"), table_name="users")
    op.drop_column("users", "google_sub")
