"""Shared response models for paginated library endpoints."""

from typing import Generic, TypeVar

from pydantic import BaseModel, Field

T = TypeVar("T")


class PaginatedResponse(BaseModel, Generic[T]):
    """A page of results plus the authoritative total matching the query."""

    items: list[T]
    total: int = Field(ge=0)
    offset: int = Field(ge=0)
    limit: int = Field(gt=0)
    status_counts: dict[str, int] = Field(default_factory=dict)
    # id -> leaderboard position among the rated titles in the tab being
    # viewed (Library, Watching...), highest first. Search, filters and paging
    # do not change it, so a title keeps its number while you look around.
    score_ranks: dict[str, int] = Field(default_factory=dict)


async def score_ranks(  # type: ignore[no-untyped-def]
    db, model, user_id, status_filter=None, status_values=None
) -> dict[str, int]:
    """Rank the user's rated, non-deleted rows of ``model``, counting only the
    statuses of the open tab so its numbers run 1, 2, 3 with no gaps. Ties go
    by title, so two titles with the same score never swap places."""
    from sqlalchemy import select

    stmt = select(model.id).where(
        model.user_id == user_id,
        model.deleted_at.is_(None),
        model.rating_overall.is_not(None),
    )
    if status_filter is not None:
        stmt = stmt.where(model.status == status_filter)
    if status_values is not None:
        stmt = stmt.where(model.status.in_(status_values))
    result = await db.execute(
        stmt.order_by(model.rating_overall.desc(), model.sort_title, model.id)
    )
    return {str(row[0]): i + 1 for i, row in enumerate(result.all())}
