"""Async SQLite database layer for HandWall sessions."""
import aiosqlite
import json
import time
from typing import List, Optional
from app.config import settings
from app.models import Session, SessionCreate, SessionUpdate, Stroke


CREATE_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    strokes TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
"""

_initialized_db_path: Optional[str] = None


def _get_db_path() -> str:
    return settings.db_path


async def init_db():
    """Initialize the database schema."""
    global _initialized_db_path
    db_path = _get_db_path()
    async with aiosqlite.connect(db_path) as db:
        await db.execute(CREATE_TABLE_SQL)
        await db.commit()
    _initialized_db_path = db_path


async def _ensure_db():
    """Lazily ensure schema exists (helpful for test clients without lifespan)."""
    if _initialized_db_path != _get_db_path():
        await init_db()


async def create_session(session_data: SessionCreate) -> Session:
    await _ensure_db()
    now = int(time.time() * 1000)
    strokes_json = json.dumps([s.model_dump() for s in session_data.strokes])
    async with aiosqlite.connect(_get_db_path()) as db:
        cursor = await db.execute(
            "INSERT INTO sessions (name, strokes, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (session_data.name, strokes_json, now, now)
        )
        await db.commit()
        session_id = cursor.lastrowid
    return Session(
        id=session_id,
        name=session_data.name,
        strokes=session_data.strokes,
        created_at=now,
        updated_at=now
    )


async def list_sessions() -> List[Session]:
    await _ensure_db()
    async with aiosqlite.connect(_get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        async with db.execute("SELECT * FROM sessions ORDER BY updated_at DESC") as cursor:
            rows = await cursor.fetchall()
    sessions = []
    for row in rows:
        strokes_data = json.loads(row["strokes"])
        strokes = [Stroke(**s) for s in strokes_data]
        sessions.append(Session(
            id=row["id"],
            name=row["name"],
            strokes=strokes,
            created_at=row["created_at"],
            updated_at=row["updated_at"]
        ))
    return sessions


async def get_session(session_id: int) -> Optional[Session]:
    await _ensure_db()
    async with aiosqlite.connect(_get_db_path()) as db:
        db.row_factory = aiosqlite.Row
        async with db.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)) as cursor:
            row = await cursor.fetchone()
    if not row:
        return None
    strokes_data = json.loads(row["strokes"])
    strokes = [Stroke(**s) for s in strokes_data]
    return Session(
        id=row["id"],
        name=row["name"],
        strokes=strokes,
        created_at=row["created_at"],
        updated_at=row["updated_at"]
    )


async def update_session(session_id: int, session_update: SessionUpdate) -> Optional[Session]:
    await _ensure_db()
    existing = await get_session(session_id)
    if not existing:
        return None
    now = int(time.time() * 1000)
    name = session_update.name if session_update.name is not None else existing.name
    strokes = session_update.strokes if session_update.strokes is not None else existing.strokes
    strokes_json = json.dumps([s.model_dump() for s in strokes])
    async with aiosqlite.connect(_get_db_path()) as db:
        await db.execute(
            "UPDATE sessions SET name = ?, strokes = ?, updated_at = ? WHERE id = ?",
            (name, strokes_json, now, session_id)
        )
        await db.commit()
    return Session(
        id=session_id,
        name=name,
        strokes=strokes,
        created_at=existing.created_at,
        updated_at=now
    )


async def delete_session(session_id: int) -> bool:
    await _ensure_db()
    existing = await get_session(session_id)
    if not existing:
        return False
    async with aiosqlite.connect(_get_db_path()) as db:
        await db.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        await db.commit()
    return True
