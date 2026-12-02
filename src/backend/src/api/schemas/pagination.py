"""Shared response models for paginated library endpoints."""

from typing import Generic, TypeVar

from pydantic import BaseModel, Field

T = TypeVar("T")


class OwnedTitle(BaseModel):
    """Just enough of a title to say it is already in the library."""

    id: str
    titles: list[str]
    year: str | None
    status: str
    score: float | None
    # "mal:5114", "anilist:21", "tvmaze:82": the same title at a provider
    ids: list[str]


class PaginatedResponse(BaseModel, Generic[T]):
    """A page of results plus the authoritative total matching the query."""

    items: list[T]
    total: int = Field(ge=0)
    offset: int = Field(ge=0)
    limit: int = Field(gt=0)
    status_counts: dict[str, int] = Field(default_factory=dict)
    # id -> leaderboard position among the rated titles in the user's Library
    # (Settings > Library), highest first. A title outside it, like a wishlist
    # one, has no rank, so Library counts with no gaps. Tabs, search, filters
    # and paging never change a title's number.
    score_ranks: dict[str, int] = Field(default_factory=dict)


async def score_ranks(  # type: ignore[no-untyped-def]
    db, model, user_id, statuses
) -> dict[str, int]:
    """Rank the user's rated, non-deleted rows of ``model`` in ``statuses`` (their
    Library). Ties go by title, so two titles with the same score never swap places."""
    from sqlalchemy import select

    stmt = select(model.id).where(
        model.user_id == user_id,
        model.deleted_at.is_(None),
        model.rating_overall.is_not(None),
        model.status.in_(statuses),
    )
    result = await db.execute(
        stmt.order_by(model.rating_overall.desc(), model.sort_title, model.id)
    )
    return {str(row[0]): i + 1 for i, row in enumerate(result.all())}
