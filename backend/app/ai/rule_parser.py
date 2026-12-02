"""Receipt Text Rule Parser (US-16 / T-47).

Extracts merchant name, transaction date, total amount (in paise/minor units),
suggested category, line items, payment mode, and per-field confidence scores from
receipt text.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any

from ml.fallback_rules import RULE_PATTERNS
from ml.merchant_normalizer import MerchantNormalizer

logger = logging.getLogger(__name__)

MONTH_MAP = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

# A bill for prepared food lists dishes such as "Butter Naan" or "Paneer Tikka". The shared
# keyword rules check Groceries first, so "butter" or "paneer" alone made the whole bill
# Groceries. These signs of an eatery are checked before those rules (suggest_category).
_EATERY_NAME_RE = re.compile(
    r"\b(?:restaurants?|restro|caf[eé]s?|cafeteria|coffee|bistro|diner|eatery|dhaba|bhojnalaya?|canteen|tiffins?|"
    r"rasoi|kitchen|tandoor|biryani|pizza|pizzeria|burgers?|fast\s*food|bakery|sweets|caterers|"
    r"swiggy|zomato|dominos?|domino's|mcdonald'?s|kfc|subway|starbucks|barbeque\s*nation)(?!\w)",
    re.IGNORECASE,
)
# Names that contain an eatery word but sell something else.
_NOT_EATERY_NAME_RE = re.compile(
    r"\b(?:instamart|super\s*market|supermarket|mart|grocer\w*|grocery|provisions?|kirana|general\s*stores?|"
    r"cyber|internet|appliances?|cookware|utensils|modular|smart\s*kitchen|interiors?)\b",
    re.IGNORECASE,
)
# Printed only on restaurant and food-delivery bills (99633x is the GST code for food service).
_EATERY_BILL_RE = re.compile(
    r"(?<![a-z] )\btable\s*(?:no|number|#|:)[\s.:#-]*[a-z]{0,2}-?\d|\bkot\s*(?:no|#|:|\d)|\bdine[\s-]*in\b|"
    r"\b(?:waiter|steward)\b|\brestaurant\s*(?:gst|bill)\b|\b99633\d\b",
    re.IGNORECASE,
)
_DISH_RE = re.compile(
    r"\b(naan|roti|kulcha|paratha|bhature|thali|tikka|masala\s*dosa|dosa|idli|uttapam|vada|biryani|pulao|fried\s*rice|"
    r"butter\s*masala|butter\s*chicken|kadai|kadhai|kofta|korma|curry|makhani|dal\s*(?:fry|tadka)|raita|lassi|"
    r"pav\s*bhaji|momos?|noodles|manchurian|burger|pizza|sandwich|omelette|bhurji|kebabs?|shawarma|soup)\b",
    re.IGNORECASE,
)
# "1kg", "500 g": sold by weight to cook at home, so dish words are packet names (ready mixes).
_PACK_WEIGHT_RE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:kgs?|g|gms?|grams?)\b", re.IGNORECASE)

# Grand total keywords ordered by specificity
TOTAL_KEYWORDS = [
    r"TOTAL AMOUNT PAYABLE",
    r"NET AMOUNT PAYABLE",
    r"NET AMOUNT DUE",
    r"NET AMOUNT PAID",
    r"NET AMOUNT",
    r"TOTAL BILL AMOUNT",
    r"TOTAL AMOUNT DUE",
    r"AMOUNT DUE",
    r"TOTAL DUE",
    r"CURRENT BILL PAYABLE",
    r"TOTAL INVOICE VALUE",
    r"INVOICE TOTAL",
    r"BILL TOTAL",
    r"BILL VALUE",
    r"FINAL AMOUNT",
    r"PAID AMOUNT",
    r"TOTAL AMOUNT PAID",
    r"TOTAL CASH RECEIVED",
    r"TOTAL CASH DUE",
    r"TOTAL PAID",
    r"TOTAL AMOUNT",
    r"TOTAL PAYABLE",
    r"TOTAL SALE",
    r"TOTAL CHARGED",
    r"ROUNDED TOTAL",
    r"ORDER TOTAL",
    r"GRAND TOTAL",
    r"AMOUNT PAYABLE",
    r"(?<!SUB\s)(?<!SUB)TOTAL(?!S)(?! SAVINGS)",
]

SUBTOTAL_KEYWORDS = [
    r"ITEMS SUBTOTAL",
    r"FOOD SUBTOTAL",
    r"SUB TOTAL",
    r"SUBTOTAL",
    r"TAXABLE AMOUNT",
    r"TAXABLE SERVICE VALUE",
    r"NET ENERGY CHARGES",
    r"NET GAS VALUE",
    r"FUEL VALUE",
]

TAX_KEYWORDS = [
    r"GST PAYABLE",
    r"ELECTRICITY DUTY",
    r"INTEGRATED GST",
    r"RESTAURANT GST",
    r"CONVENIENCE TAX",
    r"VAT / CESS",
    r"VAT",
    r"CGST",
    r"SGST",
    r"IGST",
    r"GST",
    r"TAX",
]

PAYMENT_MODE_PATTERNS = [
    (re.compile(r"\b(?:UPI|GPay|GooglePay|PhonePe|Paytm|BHIM)\b", re.IGNORECASE), "UPI"),
    (re.compile(r"\b(?:Credit Card|CreditCard)\b", re.IGNORECASE), "Credit Card"),
    (re.compile(r"\b(?:Debit Card|DebitCard)\b", re.IGNORECASE), "Debit Card"),
    (re.compile(r"\b(?:NetBanking|Net\s*Banking|Online\s*Banking)\b", re.IGNORECASE), "NetBanking"),
    (re.compile(r"\b(?:Cash|Cash\s*Payment)\b", re.IGNORECASE), "Cash"),
]


# OCR often misreads the rupee sign: as "R", "z", "?", "%", "·", "₴", "€" and similar.
# A currency marker is therefore INR / Rs / ₹, a lone R or z stuck to the digits, or any
# single symbol character. A leading "2" is NOT treated as a misread sign: that would
# change real amounts. A minus (-, − or –) is NOT a currency sign either: it makes the
# amount negative (B16: "TOTAL: -99880.00" was read as a positive 99,880).
# Used inside character classes, so the hyphen is escaped (unescaped it would form a range).
_MINUS = r"\-−–"
_CURRENCY = rf"(?:INR|Rs\.?|₹|[Rz](?=\d)|[^\w\s({_MINUS}])?"
# An optional minus sign between the currency marker and the digits: "-99880.00",
# "- 99880.00" (after a colon), "Rs -99880", "₹-99880".
_SIGN = rf"([{_MINUS}][ \t]?)?"
# What may follow a label before its value: a colon, or a dash used as a separator, which is
# always followed by a space ("TOTAL - 409.50"). A dash stuck to the digits is a minus sign.
_LABEL_SEP = r"[ \t]*(?::|-(?=[ \t]))?"
# A money amount: 1,234.50 / 1234.50 / 1234. Not part of a longer number or word, and not a
# percentage such as the 5 in "GST (5%)".
_AMOUNT = r"(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d%])"
# A line that is only an amount (with an optional misread currency sign).
_AMOUNT_ONLY_LINE_RE = re.compile(rf"^\s*{_CURRENCY}\s?{_AMOUNT}\s*$")
# The same, allowing a minus sign (used to notice a negative value printed under a label).
_SIGNED_AMOUNT_ONLY_LINE_RE = re.compile(rf"^\s*{_CURRENCY}\s?{_SIGN}{_CURRENCY}\s?{_AMOUNT}\s*$")
# A line that is only a small whole number (a quantity column).
_QTY_ONLY_LINE_RE = re.compile(r"^\s*(\d{1,3}(?:\.\d+)?)\s*(?:x|X|nos?|pcs?)?\s*$")
# How many lines after a label OCR may put its value (column layouts list labels first).
_VALUE_LOOKAHEAD_LINES = 2


def _to_float(raw: str) -> float | None:
    try:
        return float(raw.replace(",", ""))
    except ValueError:
        return None


def _signed(m: re.Match[str]) -> float | None:
    """The value of a match made with _SIGN then _AMOUNT: negative when a minus was printed."""
    v = _to_float(m.group(2))
    if v is None:
        return None
    return -v if m.group(1) else v


def _signed_values_after(text: str, match: re.Match[str]) -> list[float]:
    """Amounts that belong to one label occurrence, negative when printed with a minus.

    Either the amount right after the label on the same line (as before), or, when nothing
    follows the label on its line, the amount-only lines just below it: OCR of a column
    layout often prints "Total" on one line and its value on a later one.
    """
    line_end = text.find("\n", match.end())
    rest = text[match.end() : line_end if line_end != -1 else len(text)]
    same = re.match(rf"[ \t]*{_CURRENCY}[ \t]?{_SIGN}{_CURRENCY}[ \t]?{_AMOUNT}", rest)
    if same:
        v = _signed(same)
        return [v] if v else []
    if rest.strip() or line_end == -1:
        return []
    values: list[float] = []
    following = [ln for ln in text[line_end + 1 :].splitlines() if ln.strip()]
    for ln in following[: _VALUE_LOOKAHEAD_LINES + 1]:
        am = _SIGNED_AMOUNT_ONLY_LINE_RE.match(ln)
        if am:
            v = _signed(am)
            if v:
                values.append(v)
    if values:
        return values
    # OCR of a tilted photo can put a row's value on the line BEFORE its label.
    preceding = [ln for ln in text[: match.start()].splitlines() if ln.strip()]
    if preceding:
        am = _SIGNED_AMOUNT_ONLY_LINE_RE.match(preceding[-1])
        if am:
            v = _signed(am)
            if v:
                values.append(v)
    return values


def _values_after(text: str, match: re.Match[str]) -> list[float]:
    """The positive amounts of one label occurrence; a value printed negative is never used."""
    return [v for v in _signed_values_after(text, match) if v > 0]


# Amounts written with paise (e.g. 149.00): dates, phone and bill numbers never look like this.
# An amount with a minus stuck to it ("Discount -100000.00", "Rs -50.00") is never matched.
_PAISE_AMOUNT_RE = re.compile(
    rf"(?<![\w.,{_MINUS}]){_CURRENCY}\s?(?<![{_MINUS}])(\d{{1,3}}(?:,\d{{2,3}})+\.\d{{2}}|\d+\.\d{{2}})(?![\d%])"
)


def _printed_amounts(text: str) -> list[float]:
    """Every amount with paise printed on the bill, in reading order (repeats kept)."""
    values: list[float] = []
    for m in _PAISE_AMOUNT_RE.finditer(text):
        v = _to_float(m.group(1))
        if v is not None and v > 0:
            values.append(v)
    return values


def _same(a: float, b: float) -> bool:
    return abs(a - b) < 0.005


def _amounts_after_label(text: str, label: str, *, last: bool, signed: bool = False) -> list[float]:
    """Amounts for the first (or last) occurrence of a label that has any.

    With ``signed`` a value printed with a minus is returned as a negative number instead of
    being skipped, so callers can tell a negative total from a missing one.
    """
    read = _signed_values_after if signed else _values_after
    matches = list(re.finditer(label, text, re.IGNORECASE))
    for m in reversed(matches) if last else matches:
        values = read(text, m)
        if values:
            return values
    return []


@dataclass
class ParsedReceipt:
    """Structured representation of parsed receipt fields."""

    merchant: str | None = None
    amount_minor: int | None = None  # in paise (integer)
    total_amount: float | None = None  # in rupees (float)
    subtotal: float | None = None
    tax: float | None = None
    expense_date: date | None = None
    category: str | None = None
    payment_mode: str | None = None
    notes: str | None = None
    raw_text: str | None = None
    items: list[dict[str, Any]] = field(default_factory=list)
    confidence: dict[str, float] = field(default_factory=dict)
    is_draft: bool = True
    ocr_engine_used: str | None = None


class RuleParser:
    """Robust rule-based parser for receipt OCR text."""

    @classmethod
    def parse_text(cls, text: str | None, ocr_engine: str | None = None) -> ParsedReceipt:
        """Parse raw OCR text into structured fields with confidence scores."""
        if not text or not text.strip():
            return ParsedReceipt(
                confidence={"merchant": 0.0, "date": 0.0, "total": 0.0, "items": 0.0, "overall": 0.0},
                raw_text="",
                ocr_engine_used=ocr_engine or "none",
                is_draft=True,
            )

        raw = text.strip()
        lines = [line.strip() for line in raw.splitlines() if line.strip()]

        merchant, conf_merchant = cls.extract_merchant(lines, raw)
        exp_date, conf_date = cls.extract_date(raw)
        total_amt, conf_total = cls.extract_total(raw)
        subtotal = cls.extract_subtotal(raw)
        tax = cls.extract_tax(raw)
        if cls.total_is_negative(raw):
            # B16: a bill whose total is printed negative (a credit note, a refund or a
            # tampered bill) has no amount to suggest. Leave it empty for manual entry and do
            # not let the reconcile steps pick another number instead.
            total_amt, conf_total = None, 0.0
        else:
            total_amt, conf_total = cls.reconcile_total(raw, total_amt, conf_total, subtotal, tax)
            total_amt, conf_total, subtotal, tax = cls.reconcile_with_arithmetic(
                raw, total_amt, conf_total, subtotal, tax
            )
        payment_mode = cls.extract_payment_mode(raw)
        items, conf_items = cls.extract_items(lines)
        category = cls.suggest_category(merchant, raw)

        # Convert total to minor units (paise)
        amount_minor = int(round(total_amt * 100)) if total_amt is not None else None

        # Calculate overall confidence
        weights = [conf_merchant, conf_date, conf_total]
        overall = sum(weights) / len(weights) if weights else 0.0

        confidence = {
            "merchant": round(conf_merchant, 2),
            "date": round(conf_date, 2),
            "total": round(conf_total, 2),
            "items": round(conf_items, 2),
            "overall": round(overall, 2),
        }

        # Build descriptive draft notes
        notes_parts = []
        if merchant:
            notes_parts.append(f"Scanned bill from {merchant}")
        if items:
            notes_parts.append(f"({len(items)} line item{'s' if len(items) > 1 else ''})")
        if payment_mode:
            notes_parts.append(f"Paid via {payment_mode}")
        notes = " · ".join(notes_parts) if notes_parts else "Draft receipt from scan"

        return ParsedReceipt(
            merchant=merchant,
            amount_minor=amount_minor,
            total_amount=total_amt,
            subtotal=subtotal,
            tax=tax,
            expense_date=exp_date,
            category=category,
            payment_mode=payment_mode,
            notes=notes,
            raw_text=raw,
            items=items,
            confidence=confidence,
            is_draft=True,
            ocr_engine_used=ocr_engine,
        )

    @classmethod
    def extract_merchant(cls, lines: list[str], text: str | None = None) -> tuple[str | None, float]:
        """Extract merchant name from receipt header lines."""
        if not lines:
            return None, 0.0

        # OCR table mode joins cells of one row with tabs ("GROCERY & DAILY NEEDS<TAB>FreshMart").
        # Keep one cell: the one the bill repeats elsewhere ("Thank you for shopping with
        # FreshMart"), otherwise the first.
        full_text = text if text is not None else "\n".join(lines)
        split_lines: list[str] = []
        for line in lines:
            cells = [c.strip() for c in line.split("\t") if c.strip()]
            if len(cells) > 1:
                rest = full_text.replace(line, " ", 1).lower()
                repeated = [c for c in cells if len(c) > 2 and c.lower() in rest]
                split_lines.append(repeated[0] if repeated else cells[0])
            elif cells:
                split_lines.append(cells[0])
        lines = split_lines or lines

        # Discard decorative divider lines
        clean_lines = [
            l for l in lines
            if not set(l).issubset({"=", "-", "*", "_", "#", "~"})
        ]

        if not clean_lines:
            return None, 0.0

        # Scan the first 5 non-divider lines for merchant name
        candidate_lines = clean_lines[:5]

        # Ignore lines that are metadata tags
        ignore_keywords = [
            "GSTIN", "TAX INVOICE", "INVOICE", "BILL NO", "DATE", "TIME",
            "WELCOME", "CASHIER", "ORDER ID", "PHONE", "TEL:", "RECEIPT NO",
            "TABLE:", "CUSTOMER", "BUYER", "ADDRESS", "DL NO",
        ]

        for line in candidate_lines:
            upper = line.upper()
            if any(upper.startswith(kw) or f" {kw}" in upper for kw in ignore_keywords):
                continue
            # Also skip if line contains only numbers or dates
            if re.match(r"^[\d\s\:\/\-\,\.]+$", line):
                continue

            cleaned = re.sub(r"^[=\-\*\#\s]+|[=\-\*\#\s]+$", "", line)
            # Remove trailing suffixes like 'HOSP.', 'LTD', 'PVT LTD'
            norm = MerchantNormalizer.normalize_merchant(cleaned)
            conf = 0.95 if norm else 0.85
            return cleaned.title() if cleaned.isupper() else cleaned, conf

        return None, 0.0

    @classmethod
    def extract_date(cls, text: str) -> tuple[date | None, float]:
        """Extract transaction date, favoring labeled date lines."""
        # Pattern 1: Prefixed with Date / Bill Date / Invoice Date / Dated
        prefix_pattern = (
            r"(?:Date|Bill Date|Invoice Date|Dated)\s*[:\-]?\s*"
            r"(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2}|"
            r"\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})"
        )
        m = re.search(prefix_pattern, text, re.IGNORECASE)
        if m:
            d = cls._parse_single_date(m.group(1))
            if d:
                return d, 0.98

        # Pattern 2: Standalone numeric dates (DD/MM/YYYY or YYYY-MM-DD)
        standalone_patterns = [
            r"\b(\d{1,2}[/-]\d{1,2}[/-]\d{4})\b",
            r"\b(\d{4}[/-]\d{1,2}[/-]\d{1,2})\b",
            r"\b(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{4})\b",
        ]
        for p in standalone_patterns:
            matches = re.finditer(p, text, re.IGNORECASE)
            for match in matches:
                d = cls._parse_single_date(match.group(1))
                if d:
                    return d, 0.88

        return None, 0.0

    @classmethod
    def _parse_single_date(cls, raw: str) -> date | None:
        """Parse raw string into date object."""
        raw = raw.strip().replace(".", "/")
        # Handle textual month like '15 Sep 2026' or '15-September-2026'
        text_match = re.match(r"^(\d{1,2})[\s\-]+([A-Za-z]{3,9})[\s\-]+(\d{2,4})$", raw)
        if text_match:
            day = int(text_match.group(1))
            month_str = text_match.group(2).lower()
            year = int(text_match.group(3))
            if year < 100:
                year += 2000
            month = MONTH_MAP.get(month_str[:3])
            if month and 1 <= day <= 31:
                try:
                    return date(year, month, day)
                except ValueError:
                    return None

        # Handle numeric delimiters
        normalized = raw.replace("-", "/")
        parts = normalized.split("/")
        if len(parts) == 3:
            try:
                p1, p2, p3 = int(parts[0]), int(parts[1]), int(parts[2])
                if p1 > 1900:  # YYYY/MM/DD
                    return date(p1, p2, p3)
                if p3 < 100:
                    p3 += 2000
                # DD/MM/YYYY
                return date(p3, p2, p1)
            except ValueError:
                return None
        return None

    @classmethod
    def extract_total(cls, text: str) -> tuple[float | None, float]:
        """Extract final payable total amount, filtering out subtotals and discounts."""
        for kw in TOTAL_KEYWORDS:
            values = _amounts_after_label(text, rf"\b{kw}{_LABEL_SEP}", last=True)
            if values:
                conf = 0.98 if "TOTAL" in kw or "NET" in kw else 0.90
                return values[0], conf
        return None, 0.0

    @classmethod
    def total_candidates(cls, text: str) -> list[float]:
        """Every amount printed after the first total keyword that has one."""
        for kw in TOTAL_KEYWORDS:
            values = _amounts_after_label(text, rf"\b{kw}{_LABEL_SEP}", last=True)
            if values:
                return values
        return []

    @classmethod
    def total_is_negative(cls, text: str) -> bool:
        """True when the total that extract_total would read is printed with a minus sign.

        Same keyword order and occurrence as extract_total, but the value keeps its sign.
        """
        for kw in TOTAL_KEYWORDS:
            values = _amounts_after_label(text, rf"\b{kw}{_LABEL_SEP}", last=True, signed=True)
            if values:
                return values[0] < 0
        return False

    @classmethod
    def reconcile_total(
        cls,
        text: str,
        total: float | None,
        conf: float,
        subtotal: float | None,
        tax: float | None,
    ) -> tuple[float | None, float]:
        """Fix a total that is smaller than the subtotal (the tax value picked by mistake).

        In column layouts the value after "Total" can be the tax printed on the previous row.
        A grand total is never below the subtotal, so when that happens the candidate equal to
        subtotal + tax wins, otherwise the smallest candidate that is not below the subtotal.
        """
        if total is None or subtotal is None or total >= subtotal:
            return total, conf
        candidates = cls.total_candidates(text)
        if tax is not None:
            expected = round(subtotal + tax, 2)
            for c in candidates:
                if abs(c - expected) < 0.005:
                    return c, 0.95
        at_least_subtotal = sorted(c for c in candidates if c >= subtotal)
        if at_least_subtotal:
            return at_least_subtotal[0], 0.85
        return total, conf

    @classmethod
    def reconcile_with_arithmetic(
        cls,
        text: str,
        total: float | None,
        conf: float,
        subtotal: float | None,
        tax: float | None,
    ) -> tuple[float | None, float, float | None, float | None]:
        """Use the bill's own sums when the labels and values were read out of order.

        OCR of a tilted or table-style bill can pair a label with the wrong row's value. The
        printed amounts still add up, though: a subtotal plus its tax gives the total. When
        the labelled values do not add up, look for two printed amounts that sum to a third
        and trust that triple. A total found this way must be the largest amount on the bill,
        and a total read from its label is only replaced by that rule when none was found.
        """
        if total is not None and subtotal is not None and tax is not None and _same(subtotal + tax, total):
            return total, conf, subtotal, tax

        amounts = _printed_amounts(text)
        distinct = sorted(set(amounts), reverse=True)
        if len(distinct) < 3:
            return total, conf, subtotal, tax

        # Candidate grand totals: the labelled one first, otherwise the largest amount.
        targets = [total] if total is not None else [distinct[0]]
        for target in targets:
            for i, a in enumerate(distinct):
                if a >= target:
                    continue
                for b in distinct[i + 1 :]:
                    if _same(a + b, target):
                        # The larger part is the subtotal, the smaller one the tax.
                        new_conf = conf if total is not None else 0.8
                        return target, new_conf, a, b
        return total, conf, subtotal, tax

    @classmethod
    def extract_subtotal(cls, text: str) -> float | None:
        """Extract subtotal or taxable amount if present."""
        for kw in SUBTOTAL_KEYWORDS:
            values = _amounts_after_label(text, rf"\b{kw}{_LABEL_SEP}", last=False)
            if values:
                return values[0]
        return None

    @classmethod
    def extract_tax(cls, text: str) -> float | None:
        """Extract tax amount (CGST, SGST, IGST, VAT) if present."""
        for kw in TAX_KEYWORDS:
            label = rf"\b{kw}[ \t]*(?:@[ \t]*[\d\.]+%|\([\d\.]+%\))?{_LABEL_SEP}"
            values = _amounts_after_label(text, label, last=False)
            if values:
                return values[0]
        return None

    @classmethod
    def extract_payment_mode(cls, text: str) -> str | None:
        """Detect payment mode (UPI, Card, NetBanking, Cash)."""
        for pattern, mode in PAYMENT_MODE_PATTERNS:
            if pattern.search(text):
                return mode
        return None

    @classmethod
    def extract_items(cls, lines: list[str]) -> tuple[list[dict[str, Any]], float]:
        """Extract itemized line items from tabular receipt text."""
        items: list[dict[str, Any]] = []
        in_items = False

        header_re = re.compile(r"(?:Item|Description|Particulars|Product|Dishes|Charge)", re.IGNORECASE)
        end_re = re.compile(
            r"^(?:Subtotal|Sub\s*Total|Taxable|VAT|GST|Total|Items\s*Subtotal|Net\s*Gas|Energy\s*Charges|Fuel\s*Value)",
            re.IGNORECASE,
        )

        # Pattern for: Description   Qty   Rate   Amount
        item_re_full = re.compile(
            r"^\s*([A-Za-z0-9\(\)\'\s\.\-\&\/\+,]+?)\s+(\d+(?:\.\d+)?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s*$"
        )
        # Pattern for: Description   Amount (single item or fixed charge)
        item_re_simple = re.compile(
            r"^\s*([A-Za-z0-9\(\)\'\s\.\-\&\/\+,]+?)\s{2,}([\d,]+\.\d{2})\s*$"
        )

        for line in lines:
            stripped = line.strip()
            if not stripped or set(stripped).issubset({"=", "-", "*", "_"}):
                continue

            if header_re.search(stripped) and any(w in stripped.lower() for w in ["qty", "rate", "amount", "mrp", "price"]):
                in_items = True
                continue

            if in_items:
                if end_re.search(stripped) or stripped.startswith("==="):
                    in_items = False
                    break

                m = item_re_full.match(line)
                if m:
                    name = m.group(1).strip()
                    try:
                        qty = float(m.group(2))
                        rate = float(m.group(3).replace(",", ""))
                        amt = float(m.group(4).replace(",", ""))
                        items.append({
                            "item_name": name,
                            "quantity": qty,
                            "unit_price": rate,
                            "total_price": amt,
                        })
                    except ValueError:
                        continue
                else:
                    m2 = item_re_simple.match(line)
                    if m2:
                        name = m2.group(1).strip()
                        # Avoid catching subtotal / total lines mistakenly
                        if not any(k in name.upper() for k in ["TOTAL", "SUBTOTAL", "TAX", "CESS", "VAT"]):
                            try:
                                amt = float(m2.group(2).replace(",", ""))
                                items.append({
                                    "item_name": name,
                                    "quantity": 1.0,
                                    "unit_price": amt,
                                    "total_price": amt,
                                })
                            except ValueError:
                                continue

        if not items:
            items = cls.extract_column_items(lines, end_re)
            if items and not cls._column_items_add_up(items, lines):
                items = []

        conf = 0.92 if items else 0.0
        return items, conf

    @classmethod
    def _column_items_add_up(cls, items: list[dict[str, Any]], lines: list[str]) -> bool:
        """Column items are only trusted when their sum is printed on the bill as well.

        Reading cells line by line can pair a name with another row's amount; when that
        happens the items no longer add up to the subtotal or total, so they are dropped.
        """
        printed = _printed_amounts("\n".join(lines))
        used = [float(i["total_price"]) for i in items]
        remaining = list(printed)
        for u in used:
            for k, p in enumerate(remaining):
                if _same(p, u):
                    del remaining[k]
                    break
        items_sum = round(sum(used), 2)
        return any(_same(p, items_sum) for p in remaining)

    @classmethod
    def extract_column_items(cls, lines: list[str], end_re: re.Pattern[str]) -> list[dict[str, Any]]:
        """Items from OCR of a column layout, where each cell lands on its own line.

            Item / Qty / Amount            (header, one word per line)
            Whole Wheat Bread / 1 / ₹45.00  (name, quantity, amount on separate lines)

        A name is followed by its numbers: the last one is the line amount and must look like
        money (decimals or a currency sign); a leading whole number is the quantity, and a
        middle one the unit price.
        """
        header_word = re.compile(
            r"^(?:item|items|description|particulars|product|qty|quantity|rate|price|mrp|amount|amt)s?\.?$",
            re.IGNORECASE,
        )
        start = None
        for i, line in enumerate(lines):
            if header_word.match(line.strip()):
                block = [ln.strip().lower() for ln in lines[i : i + 4]]
                if any(w in " ".join(block) for w in ("qty", "rate", "amount", "mrp", "price")):
                    j = i
                    while j < len(lines) and header_word.match(lines[j].strip()):
                        j += 1
                    start = j
                    break
        if start is None:
            return []

        items: list[dict[str, Any]] = []
        i = start
        while i < len(lines):
            name = lines[i].strip()
            if end_re.search(name) or name.startswith("==="):
                break
            if not re.search(r"[A-Za-z]", name) or _AMOUNT_ONLY_LINE_RE.match(name):
                i += 1
                continue
            numbers: list[str] = []
            j = i + 1
            while j < len(lines) and len(numbers) < 3:
                cell = lines[j].strip()
                if _QTY_ONLY_LINE_RE.match(cell) or _AMOUNT_ONLY_LINE_RE.match(cell):
                    numbers.append(cell)
                    j += 1
                else:
                    break
            i = j
            if not numbers:
                continue
            amount_cell = _AMOUNT_ONLY_LINE_RE.match(numbers[-1])
            looks_like_money = amount_cell is not None and (
                "." in amount_cell.group(1) or not re.match(r"^\s*\d", numbers[-1])
            )
            if not looks_like_money or any(k in name.upper() for k in ("TOTAL", "TAX", "CESS", "VAT")):
                continue
            amount = _to_float(amount_cell.group(1))
            if amount is None or amount <= 0:
                continue
            qty = 1.0
            if len(numbers) >= 2:
                q = _QTY_ONLY_LINE_RE.match(numbers[0])
                if q:
                    qty = _to_float(q.group(1)) or 1.0
            unit_price = amount / qty if qty else amount
            if len(numbers) == 3:
                rate_cell = _AMOUNT_ONLY_LINE_RE.match(numbers[1])
                rate = _to_float(rate_cell.group(1)) if rate_cell else None
                if rate:
                    unit_price = rate
            items.append({
                "item_name": name,
                "quantity": qty,
                "unit_price": round(unit_price, 2),
                "total_price": amount,
            })
        return items

    @classmethod
    def suggest_category(cls, merchant: str | None, text: str) -> str:
        """Infer best matching expense category from merchant and receipt text."""
        name = merchant or ""
        if _EATERY_NAME_RE.search(name) and not _NOT_EATERY_NAME_RE.search(name):
            return "Food & Dining"
        if _EATERY_BILL_RE.search(text):
            return "Food & Dining"

        combined = f"{name} {text}".lower()
        for cat, pattern in RULE_PATTERNS:
            if pattern.search(combined):
                if cat == "Groceries" and cls._lists_dishes(text):
                    return "Food & Dining"
                return cat
        return "Other"

    @staticmethod
    def _lists_dishes(text: str) -> bool:
        """At least two different cooked dishes, and nothing sold by weight."""
        dishes = {re.sub(r"\s+", " ", d.lower()) for d in _DISH_RE.findall(text)}
        return len(dishes) >= 2 and not _PACK_WEIGHT_RE.search(text)
