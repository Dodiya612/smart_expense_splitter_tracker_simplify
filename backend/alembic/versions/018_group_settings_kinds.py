"""add group settings notification kinds (T-59)

Revision ID: 018_group_settings_kinds
Revises: 017_scale_indexes_and_keyset
Create Date: 2026-11-28 12:00:00.000000

What it changes
---------------
Adds ``group_updated``, ``member_role_changed``, ``group_archived`` and
``group_deleted`` to the allowed ``kind`` values of ``notifications`` and
``notification_preferences`` (US-21: members are told when roles or details change,
and when the group is archived or deleted).

Rollback (downgrade)
--------------------
Deletes notification and preference rows of the four new kinds (the 016 CHECK
constraints would reject them), then restores the 016 constraints. Roll the
application code back FIRST: T-59 code emits these kinds.
"""
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "018_group_settings_kinds"
down_revision: str | None = "017_scale_indexes_and_keyset"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Kinds allowed after 016_budgets (017 does not change them).
OLD_KINDS = (
    "group_expense_created",
    "group_expense_updated",
    "group_expense_deleted",
    "settlement_recorded",
    "member_joined",
    "invitation_received",
    "invitation_accepted",
    "invitation_declined",
    "member_removed",
    "member_left",
    "password_changed",
    "recurring_expense_upcoming",
    "recurring_expense_skipped",
    "budget_warning",
    "budget_exceeded",
)
ADDED_KINDS = ("group_updated", "member_role_changed", "group_archived", "group_deleted")
NEW_KINDS = OLD_KINDS + ADDED_KINDS

CONSTRAINTS = (
    ("notifications", "ck_notifications_kind_valid"),
    ("notification_preferences", "ck_notification_preferences_kind_valid"),
)


def _in(values: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in values)


def _replace_kind_constraints(kinds: Sequence[str]) -> None:
    for table, name in CONSTRAINTS:
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, f"kind IN ({_in(kinds)})")


def upgrade() -> None:
    _replace_kind_constraints(NEW_KINDS)


def downgrade() -> None:
    op.execute(f"DELETE FROM notifications WHERE kind IN ({_in(ADDED_KINDS)})")
    op.execute(f"DELETE FROM notification_preferences WHERE kind IN ({_in(ADDED_KINDS)})")
    _replace_kind_constraints(OLD_KINDS)
