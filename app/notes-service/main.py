"""
Notes Service — FastAPI backend.

Auth flow:
  1. Frontend gets a JWT from Keycloak after user login
  2. Frontend sends the JWT in every request: Authorization: Bearer <token>
  3. This service validates the JWT by checking its signature against
     Keycloak's public keys (JWKS endpoint) — no database call needed
  4. The user's ID is extracted from the token's 'sub' claim
"""

import os
import httpx
from functools import lru_cache
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Depends, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import JWTError, jwt
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession
from sqlalchemy.orm import sessionmaker, DeclarativeBase
from sqlalchemy import Column, String, Text, DateTime, select
from sqlalchemy.sql import func
import asyncio

# ── Config from environment variables ───────────────────────────────────────
KEYCLOAK_URL   = os.getenv("KEYCLOAK_URL",   "http://keycloak-service.keycloak.svc.cluster.local")
KEYCLOAK_REALM = os.getenv("KEYCLOAK_REALM", "notes-app")
DATABASE_URL   = os.getenv("DATABASE_URL",   "postgresql+asyncpg://notes:notes@app-postgres/notesdb")

# ── SQLAlchemy setup ─────────────────────────────────────────────────────────
engine = create_async_engine(DATABASE_URL, echo=False)
AsyncSessionLocal = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Note(Base):
    __tablename__ = "notes"
    id         = Column(String, primary_key=True, default=lambda: __import__('uuid').uuid4().hex)
    user_id    = Column(String, nullable=False, index=True)
    username   = Column(String, nullable=False)
    title      = Column(String, nullable=False)
    content    = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now())


# ── Lifespan: create tables on startup ──────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield

app = FastAPI(title="Notes Service", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

bearer = HTTPBearer()


# ── JWT Validation ───────────────────────────────────────────────────────────
@lru_cache(maxsize=1)
def _get_jwks_uri() -> str:
    """
    Fetch Keycloak's OIDC discovery document to find the JWKS endpoint.
    Cached: this URL never changes while the realm exists.
    """
    url = f"{KEYCLOAK_URL}/realms/{KEYCLOAK_REALM}/.well-known/openid-configuration"
    r = httpx.get(url, timeout=10)
    r.raise_for_status()
    return r.json()["jwks_uri"]


def _get_public_keys():
    """Fetch Keycloak's current signing keys. Called on every request (keys can rotate)."""
    r = httpx.get(_get_jwks_uri(), timeout=10)
    r.raise_for_status()
    return r.json()["keys"]


def verify_token(token: str) -> dict:
    try:
        payload = jwt.decode(
            token,
            _get_public_keys(),
            algorithms=["RS256"],
            options={"verify_aud": False},
            issuer=f"{KEYCLOAK_URL}/realms/{KEYCLOAK_REALM}",
        )
        return payload
    except JWTError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token: {e}",
        )


async def get_current_user(
    creds: HTTPAuthorizationCredentials = Depends(bearer),
) -> dict:
    return verify_token(creds.credentials)


# ── DB Session dependency ─────────────────────────────────────────────────────
async def get_db():
    async with AsyncSessionLocal() as session:
        yield session


# ── Models ────────────────────────────────────────────────────────────────────
class NoteCreate(BaseModel):
    title:   str
    content: str


class NoteOut(BaseModel):
    id:         str
    user_id:    str
    username:   str
    title:      str
    content:    str
    created_at: str

    class Config:
        from_attributes = True


# ── Routes ────────────────────────────────────────────────────────────────────
@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/api/notes", response_model=list[NoteOut])
async def list_notes(
    user: dict = Depends(get_current_user),
    db:   AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Note).where(Note.user_id == user["sub"]).order_by(Note.created_at.desc())
    )
    notes = result.scalars().all()
    return [
        NoteOut(
            id=n.id,
            user_id=n.user_id,
            username=n.username,
            title=n.title,
            content=n.content,
            created_at=str(n.created_at),
        )
        for n in notes
    ]


@app.post("/api/notes", response_model=NoteOut, status_code=201)
async def create_note(
    body: NoteCreate,
    user: dict = Depends(get_current_user),
    db:   AsyncSession = Depends(get_db),
):
    note = Note(
        user_id=user["sub"],
        username=user.get("preferred_username", "unknown"),
        title=body.title,
        content=body.content,
    )
    db.add(note)
    await db.commit()
    await db.refresh(note)
    return NoteOut(
        id=note.id,
        user_id=note.user_id,
        username=note.username,
        title=note.title,
        content=note.content,
        created_at=str(note.created_at),
    )


@app.delete("/api/notes/{note_id}", status_code=204)
async def delete_note(
    note_id: str,
    user: dict = Depends(get_current_user),
    db:   AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Note).where(Note.id == note_id, Note.user_id == user["sub"])
    )
    note = result.scalar_one_or_none()
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    await db.delete(note)
    await db.commit()