"""SQLite persistence for alert state and provisional homework submissions."""

import json
import os
import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from src.config.settings import PROJECT_ROOT

_SCHEMA = """
CREATE TABLE IF NOT EXISTS automation_alerts (
    event_id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    student_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    telegram_message_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS automation_homework (
    submission_id TEXT PRIMARY KEY,
    record TEXT NOT NULL,
    feedback_status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    student_id TEXT
);
CREATE TABLE IF NOT EXISTS telegram_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    phone_normalized TEXT,
    student_code TEXT,
    telegram_username TEXT,
    display_name TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"""
# PRAGMA user_version of a database whose migrations have all been applied.
_SCHEMA_VERSION = 2


class AutomationConflict(ValueError):
    """An existing event is bound to different data or a different state."""


def _encode(value: dict[str, Any]) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def _migrate(db: sqlite3.Connection) -> None:
    """Upgrade databases created by earlier releases; a no-op once they are current."""
    if db.execute("PRAGMA user_version").fetchone()[0] >= _SCHEMA_VERSION:
        return
    db.execute("BEGIN IMMEDIATE")  # Serializes concurrent upgrades; re-check under the write lock.
    try:
        if db.execute("PRAGMA user_version").fetchone()[0] < 1:
            # 1: homework rows carry their roster student ID so staff can list them per student.
            columns = {row["name"] for row in db.execute("PRAGMA table_info(automation_homework)")}
            if "student_id" not in columns:
                db.execute("ALTER TABLE automation_homework ADD COLUMN student_id TEXT")
            rows = db.execute(
                "SELECT submission_id, record FROM automation_homework WHERE student_id IS NULL"
            ).fetchall()
            db.executemany(
                "UPDATE automation_homework SET student_id = ? WHERE submission_id = ?",
                [(json.loads(row["record"]).get("student_id"), row["submission_id"]) for row in rows],
            )
            # Index entries end with the rowid, so this also serves newest-first keyset pages.
            db.execute(
                "CREATE INDEX IF NOT EXISTS automation_homework_by_student ON automation_homework (student_id)"
            )
            db.execute("PRAGMA user_version = 1")
        if db.execute("PRAGMA user_version").fetchone()[0] < 2:
            db.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS telegram_links_phone_uq "
                "ON telegram_links (phone_normalized) WHERE phone_normalized IS NOT NULL"
            )
            db.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS telegram_links_code_uq "
                "ON telegram_links (student_code) WHERE student_code IS NOT NULL"
            )
            db.execute("PRAGMA user_version = 2")
        db.commit()
    except BaseException:
        db.rollback()
        raise


@contextmanager
def _connection():
    configured = os.getenv("EDUWISE_AUTOMATION_DB") or os.getenv("EDUWISE_ALERT_DB")
    path = Path(configured) if configured else PROJECT_ROOT / "var" / "academic_alerts.sqlite3"
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        db.executescript(_SCHEMA)
        _migrate(db)
        with db:
            yield db
    finally:
        db.close()


def reserve_alert(event_id: str, fingerprint: str, student_id: str, payload: dict) -> str:
    with _connection() as db:
        db.execute(
            "INSERT INTO automation_alerts (event_id, fingerprint, student_id, payload) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(event_id) DO NOTHING",
            (event_id, fingerprint, student_id, _encode(payload)),
        )
        event = db.execute("SELECT * FROM automation_alerts WHERE event_id = ?", (event_id,)).fetchone()
        if event["fingerprint"] != fingerprint:
            raise AutomationConflict("Idempotency key is already bound to another risk evaluation")
        return event["status"]


def get_alert(event_id: str) -> dict | None:
    with _connection() as db:
        event = db.execute(
            "SELECT event_id, student_id, status, telegram_message_id, updated_at, payload "
            "FROM automation_alerts WHERE event_id = ?", (event_id,)
        ).fetchone()
        return dict(event) if event else None


def claim_alert(event_id: str, guardian_chat_id: str | None) -> dict | None:
    with _connection() as db:
        db.execute("BEGIN IMMEDIATE")
        event = db.execute("SELECT status, payload FROM automation_alerts WHERE event_id = ?", (event_id,)).fetchone()
        if not event or event["status"] != "pending":
            return None
        payload = json.loads(event["payload"])
        if not guardian_chat_id or payload["telegram_chat_id"] != guardian_chat_id:
            db.execute(
                "UPDATE automation_alerts SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE event_id = ?",
                (event_id,),
            )
            return None
        db.execute(
            "UPDATE automation_alerts SET status = 'sending', updated_at = CURRENT_TIMESTAMP WHERE event_id = ?",
            (event_id,),
        )
        return {key: value for key, value in payload.items() if not key.startswith("_")}


def normalize_phone(raw: str | None) -> str | None:
    """Normalize local/international phone numbers to digits-only E.164 (Egypt 01x -> 201x)."""
    if not raw or not isinstance(raw, str):
        return None
    stripped = raw.strip()
    digits = re.sub(r"\D+", "", stripped)
    if stripped.startswith("00") and len(digits) > 10:
        digits = digits[2:]
    if len(digits) == 11 and digits.startswith("01"):
        digits = f"2{digits}"
    elif len(digits) == 12 and digits.startswith("2001"):
        digits = f"20{digits[3:]}"
    return digits if 7 <= len(digits) <= 15 else None


def upsert_telegram_link(
    chat_id: str,
    *,
    phone_number: str | None = None,
    student_code: str | None = None,
    telegram_username: str | None = None,
    display_name: str | None = None,
) -> dict[str, str | None]:
    """Bind a Telegram chat ID to a normalized phone number and/or student code."""
    phone_norm = normalize_phone(phone_number)
    code_norm = student_code.strip().upper() if isinstance(student_code, str) and student_code.strip() else None
    if not phone_norm and not code_norm:
        raise ValueError("Provide a valid phone number or student code")

    with _connection() as db:
        if phone_norm:
            db.execute("DELETE FROM telegram_links WHERE phone_normalized = ?", (phone_norm,))
            db.execute(
                "INSERT INTO telegram_links (chat_id, phone_normalized, student_code, telegram_username, display_name) "
                "VALUES (?, ?, NULL, ?, ?)",
                (chat_id, phone_norm, telegram_username, display_name),
            )
        if code_norm:
            db.execute("DELETE FROM telegram_links WHERE student_code = ?", (code_norm,))
            db.execute(
                "INSERT INTO telegram_links (chat_id, phone_normalized, student_code, telegram_username, display_name) "
                "VALUES (?, NULL, ?, ?, ?)",
                (chat_id, code_norm, telegram_username, display_name),
            )
    return {"chat_id": chat_id, "phone_normalized": phone_norm, "student_code": code_norm}


def resolve_telegram_chat_id(
    *,
    student_code: str | None = None,
    guardian_phone: str | None = None,
    student_phone: str | None = None,
) -> str | None:
    """Resolve a linked Telegram chat_id by guardian phone, student phone, or student code."""
    phone_candidates = [p for p in (normalize_phone(guardian_phone), normalize_phone(student_phone)) if p]
    code_norm = student_code.strip().upper() if isinstance(student_code, str) and student_code.strip() else None
    if not phone_candidates and not code_norm:
        return None
    with _connection() as db:
        for phone in phone_candidates:
            row = db.execute(
                "SELECT chat_id FROM telegram_links WHERE phone_normalized = ?",
                (phone,),
            ).fetchone()
            if row:
                return row["chat_id"]
        if code_norm:
            row = db.execute(
                "SELECT chat_id FROM telegram_links WHERE student_code = ?",
                (code_norm,),
            ).fetchone()
            if row:
                return row["chat_id"]
    return None


def finish_alert(event_id: str, student_id: str, status: str, message_id: int | None) -> None:
    with _connection() as db:
        changed = db.execute(
            "UPDATE automation_alerts SET status = ?, telegram_message_id = ?, updated_at = CURRENT_TIMESTAMP "
            "WHERE event_id = ? AND student_id = ? AND status = 'sending'",
            (status, message_id, event_id, student_id),
        ).rowcount
        if not changed:
            event = db.execute("SELECT * FROM automation_alerts WHERE event_id = ?", (event_id,)).fetchone()
            if not event:
                raise KeyError(event_id)
            if (event["student_id"], event["status"], event["telegram_message_id"]) != (student_id, status, message_id):
                raise AutomationConflict("Alert callback does not match the reserved delivery")


def get_homework(submission_id: str) -> dict | None:
    with _connection() as db:
        row = db.execute(
            "SELECT record, feedback_status FROM automation_homework WHERE submission_id = ?", (submission_id,)
        ).fetchone()
        return {**json.loads(row["record"]), "feedback_status": row["feedback_status"]} if row else None


def list_student_homework(student_id: str, limit: int, before: int | None = None) -> tuple[list[dict], int | None]:
    """Return one page of a student's graded submissions, newest first.

    Each item is the stored grade record plus its ``seq`` (insertion order),
    ``feedback_status`` and ISO 8601 UTC ``created_at``. Pass the returned
    cursor as ``before`` to read the next page; it is None on the last page.
    """
    query = (
        "SELECT rowid AS seq, record, feedback_status, strftime('%Y-%m-%dT%H:%M:%SZ', created_at) AS created_at "
        "FROM automation_homework WHERE student_id = ?"
    )
    parameters: list[Any] = [student_id]
    if before is not None:
        query += " AND rowid < ?"
        parameters.append(before)
    query += " ORDER BY rowid DESC LIMIT ?"
    parameters.append(limit + 1)
    with _connection() as db:
        rows = db.execute(query, parameters).fetchall()
    items = [
        {
            **json.loads(row["record"]),
            "seq": row["seq"],
            "feedback_status": row["feedback_status"],
            "created_at": row["created_at"],
        }
        for row in rows[:limit]
    ]
    return items, (items[-1]["seq"] if len(rows) > limit else None)


def save_homework(submission_id: str, record: dict) -> tuple[dict, bool]:
    with _connection() as db:
        created = db.execute(
            "INSERT INTO automation_homework (submission_id, student_id, record) VALUES (?, ?, ?) "
            "ON CONFLICT(submission_id) DO NOTHING", (submission_id, record["student_id"], _encode(record))
        ).rowcount == 1
        stored = db.execute(
            "SELECT record FROM automation_homework WHERE submission_id = ?", (submission_id,)
        ).fetchone()
        immutable = json.loads(stored["record"])
        fields = ("student_id", "assignment_code", "rubric_version")
        if any(immutable[key] != record[key] for key in fields):
            raise AutomationConflict("Submission ID is already bound to another assignment")
        return immutable, created


def finish_homework_feedback(submission_id: str, status: str) -> None:
    with _connection() as db:
        changed = db.execute(
            "UPDATE automation_homework SET feedback_status = ? WHERE submission_id = ? AND feedback_status = 'pending'",
            (status, submission_id),
        ).rowcount
        if not changed:
            row = db.execute(
                "SELECT feedback_status FROM automation_homework WHERE submission_id = ?", (submission_id,)
            ).fetchone()
            if not row:
                raise KeyError(submission_id)
            if row["feedback_status"] != status:
                raise AutomationConflict("Homework feedback already has a different delivery outcome")
