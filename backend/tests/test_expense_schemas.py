import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, raiseload

from app.models import Category, Expense, ExpensePayment, ExpenseShare, Group, User
from app.schemas import shared_expense as shared_schemas
from app.schemas.expense import (
    MAX_AMOUNT_PAISE,
    ExpenseCreate,
    ExpenseResponse,
    ExpenseUpdate,
    validate_expense_date_not_future,
    validate_paise_amount,
)


def test_validate_paise_amount_valid():
    assert validate_paise_amount(1) == 1
    assert validate_paise_amount(25000) == 25000
    assert validate_paise_amount("5000") == 5000


def test_validate_paise_amount_rejects_bool():
    with pytest.raises(ValueError, match="cannot be a boolean"):
        validate_paise_amount(True)
    with pytest.raises(ValueError, match="cannot be a boolean"):
        validate_paise_amount(False)


def test_validate_paise_amount_rejects_float():
    with pytest.raises(ValueError, match="Floating-point money values are not allowed"):
        validate_paise_amount(250.50)
    with pytest.raises(ValueError, match="Floating-point money values are not allowed"):
        validate_paise_amount(100.0)


def test_validate_paise_amount_rejects_zero_and_negative():
    with pytest.raises(ValueError, match="strictly greater than zero"):
        validate_paise_amount(0)
    with pytest.raises(ValueError, match="strictly greater than zero"):
        validate_paise_amount(-100)


def test_validate_expense_date():
    today = datetime.now(UTC).date()
    tomorrow = today + timedelta(days=1)
    day_after = today + timedelta(days=2)
    yesterday = today - timedelta(days=1)

    assert validate_expense_date_not_future(today) == today
    assert validate_expense_date_not_future(tomorrow) == tomorrow
    assert validate_expense_date_not_future(yesterday) == yesterday

    with pytest.raises(ValueError, match="cannot be later than tomorrow"):
        validate_expense_date_not_future(day_after)


def test_expense_create_valid_amount_minor():
    cat_id = uuid.uuid4()
    exp = ExpenseCreate(
        amount_minor=15000,
        description="Coffee with client",
        category_id=cat_id,
    )
    assert exp.amount_minor == 15000
    assert exp.amount_paise == 15000
    assert exp.description == "Coffee with client"
    assert exp.category_id == cat_id
    assert exp.expense_date == datetime.now(UTC).date()
    assert exp.occurred_on == exp.expense_date


def test_expense_create_valid_amount_paise_alias():
    cat_id = uuid.uuid4()
    exp = ExpenseCreate(
        amount_paise=29900,
        description="Book purchase",
        category_id=cat_id,
        occurred_on=date(2026, 10, 20),
    )
    assert exp.amount_minor == 29900
    assert exp.amount_paise == 29900
    assert exp.expense_date == date(2026, 10, 20)
    assert exp.occurred_on == date(2026, 10, 20)


def test_expense_create_rejects_zero_and_negative():
    cat_id = uuid.uuid4()
    with pytest.raises(ValidationError):
        ExpenseCreate(
            amount_minor=0,
            description="Free item",
            category_id=cat_id,
        )
    with pytest.raises(ValidationError):
        ExpenseCreate(
            amount_minor=-500,
            description="Negative item",
            category_id=cat_id,
        )


def test_expense_create_rejects_empty_description():
    cat_id = uuid.uuid4()
    with pytest.raises(ValidationError):
        ExpenseCreate(
            amount_minor=1000,
            description="   ",
            category_id=cat_id,
        )


def test_expense_create_rejects_future_date():
    cat_id = uuid.uuid4()
    future_date = datetime.now(UTC).date() + timedelta(days=5)
    with pytest.raises(ValidationError):
        ExpenseCreate(
            amount_minor=1000,
            description="Lunch",
            category_id=cat_id,
            expense_date=future_date,
        )


def test_expense_update_partial():
    update_data = ExpenseUpdate(
        description="Updated lunch",
        amount_minor=20000,
        version=1,
    )
    assert update_data.description == "Updated lunch"
    assert update_data.amount_minor == 20000
    assert update_data.amount_paise == 20000
    assert update_data.category_id is None
    assert update_data.version == 1


def test_expense_response_serialization():
    exp_id = uuid.uuid4()
    u_id = uuid.uuid4()
    c_id = uuid.uuid4()
    now = datetime.now(UTC)
    today = now.date()

    resp = ExpenseResponse(
        id=exp_id,
        user_id=u_id,
        category_id=c_id,
        amount_minor=35000,
        amount_paise=35000,
        description="Dinner",
        expense_date=today,
        occurred_on=today,
        notes="Card payment",
        merchant="Italian Bistro",
        payment_mode="card",
        receipt_id=None,
        version=1,
        created_at=now,
        updated_at=now,
        deleted_at=None,
    )

    dumped = resp.model_dump(by_alias=True)
    assert dumped["id"] == exp_id
    assert dumped["userId"] == u_id
    assert dumped["categoryId"] == c_id
    assert dumped["amountMinor"] == 35000
    assert dumped["amountPaise"] == 35000
    assert dumped["expenseDate"] == today
    assert dumped["occurredOn"] == today
    assert dumped["paymentMode"] == "card"
    assert dumped["merchant"] == "Italian Bistro"
    assert dumped["version"] == 1


# ------------------------------------------------------------------------------
# Your share of a group expense (Home "Recent expenses", US-10 / US-13)
# ------------------------------------------------------------------------------


@pytest.fixture
def expense_db():
    """A real in-memory database with only the tables an expense needs."""
    engine = create_engine("sqlite://")
    models = (User, Group, Category, Expense, ExpensePayment, ExpenseShare)
    Expense.metadata.create_all(engine, tables=[m.__table__ for m in models])
    with Session(engine, expire_on_commit=False) as session:
        yield session
    engine.dispose()


def save_expense(
    db: Session, owner: uuid.UUID, amount: int, group: uuid.UUID | None, shares: dict[uuid.UUID, int]
) -> uuid.UUID:
    expense = Expense(
        id=uuid.uuid4(),
        user_id=owner,
        group_id=group,
        category_id=uuid.uuid4(),
        amount_minor=amount,
        description="Groceries for the week",
        expense_date=date(2026, 12, 1),
    )
    db.add(expense)
    for user_id, paise in shares.items():
        db.add(ExpenseShare(expense_id=expense.id, user_id=user_id, amount_paise=paise, rule="equal"))
    db.commit()
    db.expunge_all()
    return expense.id


def load(db: Session, expense_id: uuid.UUID, *options) -> Expense:
    return db.execute(select(Expense).where(Expense.id == expense_id).options(*options)).scalar_one()


def test_group_expense_returns_the_owners_share_and_the_full_amount(expense_db):
    owner, friend = uuid.uuid4(), uuid.uuid4()
    expense_id = save_expense(expense_db, owner, 90001, uuid.uuid4(), {owner: 45000, friend: 45001})

    dumped = ExpenseResponse.model_validate(load(expense_db, expense_id)).model_dump(by_alias=True)

    assert dumped["yourSharePaise"] == 45000
    assert dumped["amountPaise"] == 90001
    assert dumped["amountMinor"] == 90001


def test_owner_who_paid_but_is_not_in_the_split_has_a_zero_share(expense_db):
    owner, friend = uuid.uuid4(), uuid.uuid4()
    expense_id = save_expense(expense_db, owner, 5000, uuid.uuid4(), {friend: 5000})

    assert ExpenseResponse.model_validate(load(expense_db, expense_id)).your_share_paise == 0


def test_personal_expense_has_no_share(expense_db):
    expense_id = save_expense(expense_db, uuid.uuid4(), 5000, None, {})

    assert ExpenseResponse.model_validate(load(expense_db, expense_id)).your_share_paise is None


def test_shares_that_are_not_loaded_are_never_read_from_the_database(expense_db):
    owner = uuid.uuid4()
    expense_id = save_expense(expense_db, owner, 5000, uuid.uuid4(), {owner: 5000})

    expense = load(expense_db, expense_id, raiseload(Expense.shares))

    assert ExpenseResponse.model_validate(expense).your_share_paise is None


# F-03: amounts are bounded by the BIGINT column they are stored in.
BIGINT_MAX = 9_223_372_036_854_775_807


def test_expense_amount_max_is_bigint_max():
    assert MAX_AMOUNT_PAISE == BIGINT_MAX
    assert shared_schemas.MAX_AMOUNT_PAISE == BIGINT_MAX


def test_expense_create_and_update_accept_bigint_max():
    created = ExpenseCreate(amount_minor=BIGINT_MAX, description="Max", category_id=uuid.uuid4())
    assert created.amount_minor == created.amount_paise == BIGINT_MAX
    updated = ExpenseUpdate(amount_paise=BIGINT_MAX)
    assert updated.amount_minor == BIGINT_MAX


@pytest.mark.parametrize("field", ["amount_minor", "amount_paise", "amountMinor", "amountPaise"])
def test_expense_create_and_update_reject_above_bigint_max(field):
    with pytest.raises(ValidationError):
        ExpenseCreate.model_validate({field: BIGINT_MAX + 1, "description": "Big", "category_id": str(uuid.uuid4())})
    with pytest.raises(ValidationError):
        ExpenseUpdate.model_validate({field: BIGINT_MAX + 1})


def test_shared_expense_schemas_bound_amounts():
    category = str(uuid.uuid4())
    ok = shared_schemas.SharedExpenseCreateRequest.model_validate(
        {"amountPaise": BIGINT_MAX, "description": "Max", "categoryId": category}
    )
    assert ok.amount_paise == ok.amount_minor == BIGINT_MAX

    for field in ("amount_minor", "amount_paise"):
        with pytest.raises(ValidationError):
            shared_schemas.SharedExpenseCreateRequest.model_validate(
                {field: BIGINT_MAX + 1, "description": "Big", "categoryId": category}
            )
        with pytest.raises(ValidationError):
            shared_schemas.SharedExpenseUpdateRequest.model_validate({field: BIGINT_MAX + 1})

    with pytest.raises(ValidationError):
        shared_schemas.SharedExpenseCreateRequest.model_validate(
            {
                "amountPaise": 100,
                "description": "Big payer",
                "categoryId": category,
                "payments": {str(uuid.uuid4()): BIGINT_MAX + 1},
            }
        )
