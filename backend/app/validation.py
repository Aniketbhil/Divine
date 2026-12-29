import math
import re
from datetime import date

from app.schemas import (
    CollectedAnswer,
    ExtractedAnswer,
    FormField,
    canonical_field_id,
)

EXCLUDED_INPUT_TYPES = frozenset(
    {"hidden", "submit", "button", "reset", "image", "file", "password"}
)

SENSITIVE_PATTERNS: tuple[re.Pattern[str], ...] = (
    # Password & secrets
    re.compile(r"\b(password|passwd|pwd|passphrase|passcode)\b"),
    re.compile(r"\b(secret|api)\s+key\b"),
    # OTP / MFA / verification codes
    re.compile(r"\b(otp|mfa|2fa|totp)\b"),
    re.compile(r"\bone\s+time\s+(password|passcode|code|pin)\b"),
    re.compile(r"\b(verification|security|auth|authentication)\s+code\b"),
    re.compile(
        r"\b(mpin|atm\s+pin|card\s+pin|upi\s+pin|login\s+pin|security\s+pin|secret\s+pin)\b"
    ),
    # Payment cards & banking
    re.compile(r"\b(credit|debit|payment)\s+card\b"),
    re.compile(
        r"\bcard\s+(number|no|num|holder|exp|expiry|expiration|code|security|cvv|cvc|csc|pin)\b"
    ),
    re.compile(r"\bcc\s+(num|number|exp|expiry|expiration|csc|cvv|cvc|name|type)\b"),
    re.compile(r"\b(cvv|cvc|csc|iban)\b"),
    re.compile(r"\bupi\s+id\b"),
    re.compile(r"\b(routing|bank\s+account|account)\s+(number|no|num)\b"),
    # Government IDs
    re.compile(r"\b(ssn|ein|tin|aadhaar|aadhar|uidai|passport|pan)\b"),
    re.compile(r"\bsocial\s+security\b"),
    re.compile(r"\btax\s+(id|number|no|num)\b"),
    re.compile(r"\bdriv(?:er|ers|ing)\s+licen[sc]e\b"),
    re.compile(r"\bdl\s+(number|no|num)\b"),
    re.compile(r"\b(national|gov|govt|government|citizen|citizenship|voter)\s+id\b"),
    re.compile(r"\bepic\s+(no|number|num)\b"),
    re.compile(r"\b(ration|green)\s+card\b"),
    re.compile(r"\bvisa\s+(number|no|num)\b"),
    re.compile(r"\b(nin|sin)\s+(number|no|num)\b"),
)

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TRUE_STRINGS = frozenset({"true", "yes", "1", "on", "checked"})
FALSE_STRINGS = frozenset({"false", "no", "0", "off", "unchecked"})


def _normalize_for_match(text: str) -> str:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    lowered = spaced.lower()
    cleaned = re.sub(r"[-_./:]+", " ", lowered)
    return re.sub(r"\s+", " ", cleaned).strip()


def is_sensitive_text(text: str) -> bool:
    normalized = _normalize_for_match(text)
    if not normalized:
        return False
    return any(pattern.search(normalized) for pattern in SENSITIVE_PATTERNS)


def is_sensitive_field(field: FormField) -> bool:
    field_type = field.type.lower().strip()
    if field_type in EXCLUDED_INPUT_TYPES:
        return True
    return (
        is_sensitive_text(field.name)
        or is_sensitive_text(field.id)
        or is_sensitive_text(field.label)
    )


def find_sensitive_field_ids(
    fields: list[FormField],
    answers: list[CollectedAnswer],
) -> list[str]:
    flagged: list[str] = []
    for field in fields:
        if is_sensitive_field(field):
            flagged.append(canonical_field_id(field) or field.type)
    for answer in answers:
        if is_sensitive_text(answer.field_id):
            flagged.append(answer.field_id)
    return flagged


def validate_answer_value(
    field: FormField,
    raw_value: str | bool,
) -> tuple[bool, str | bool]:
    if field.disabled:
        return False, ""

    field_type = field.type.lower().strip()

    if field_type == "checkbox":
        if isinstance(raw_value, bool):
            return True, raw_value
        normalized = raw_value.strip().lower()
        if normalized in TRUE_STRINGS:
            return True, True
        if normalized in FALSE_STRINGS:
            return True, False
        return False, ""

    if not isinstance(raw_value, str):
        return False, ""

    value = raw_value.strip()
    if not value:
        return False, ""

    if field_type in {"select", "radio"}:
        real_options = [
            option for option in field.options if option.value.strip() != ""
        ]
        if not real_options:
            return False, ""
        target = re.sub(r"\s+", " ", value).lower()
        for option in real_options:
            opt_value = re.sub(r"\s+", " ", option.value).strip().lower()
            opt_label = re.sub(r"\s+", " ", option.label).strip().lower()
            if target == opt_value or target == opt_label:
                return True, option.value
        return False, ""

    constraints = field.constraints

    if field_type == "email" and not EMAIL_PATTERN.fullmatch(value):
        return False, ""

    if field_type == "number":
        try:
            numeric = float(value)
        except ValueError:
            return False, ""
        if not math.isfinite(numeric):
            return False, ""
        if constraints.min is not None:
            try:
                if numeric < float(constraints.min):
                    return False, ""
            except ValueError:
                pass
        if constraints.max is not None:
            try:
                if numeric > float(constraints.max):
                    return False, ""
            except ValueError:
                pass

    if field_type == "date":
        try:
            parsed_date = date.fromisoformat(value)
        except ValueError:
            return False, ""
        if constraints.min is not None:
            try:
                if parsed_date < date.fromisoformat(constraints.min):
                    return False, ""
            except ValueError:
                pass
        if constraints.max is not None:
            try:
                if parsed_date > date.fromisoformat(constraints.max):
                    return False, ""
            except ValueError:
                pass

    if constraints.maxlength is not None and len(value) > constraints.maxlength:
        return False, ""

    if constraints.pattern:
        try:
            if not re.fullmatch(constraints.pattern, value):
                return False, ""
        except re.error:
            return False, ""

    return True, value


def process_model_answers(
    fields: list[FormField],
    existing_answers: list[CollectedAnswer],
    candidate_answers: list[ExtractedAnswer],
    min_confidence: float,
) -> tuple[list[ExtractedAnswer], list[str], bool]:
    fields_by_id: dict[str, FormField] = {}
    for field in fields:
        cid = canonical_field_id(field)
        if cid:
            fields_by_id[cid] = field

    merged_values: dict[str, str | bool] = {}
    for existing in existing_answers:
        field = fields_by_id.get(existing.field_id)
        if field is None:
            continue
        ok, normalized = validate_answer_value(field, existing.value)
        if ok:
            merged_values[existing.field_id] = normalized

    accepted: dict[str, ExtractedAnswer] = {}
    for candidate in candidate_answers:
        field = fields_by_id.get(candidate.field_id)
        if field is None:
            continue
        if candidate.confidence < min_confidence:
            continue
        ok, normalized = validate_answer_value(field, candidate.value)
        if not ok:
            continue
        cleaned = ExtractedAnswer(
            field_id=candidate.field_id,
            value=normalized,
            confidence=candidate.confidence,
        )
        accepted[candidate.field_id] = cleaned
        merged_values[candidate.field_id] = normalized

    missing_required = [
        cid
        for cid, field in fields_by_id.items()
        if field.required and not field.hasValue and cid not in merged_values
    ]
    done = len(missing_required) == 0
    return list(accepted.values()), missing_required, done
