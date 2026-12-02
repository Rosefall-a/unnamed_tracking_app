"""What the movie, TV show and anime routes do the same way: the library list
with its status counts and ranks, and the soft-delete / trash / restore /
purge life cycle. Each route module passes in its own model and wording."""

import time
from datetime import date
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, case, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.api.schemas.pagination import OwnedTitle, PaginatedResponse, score_ranks


def title_search(columns: list[Any], search: str | None) -> ColumnElement[bool] | None:
    """A case-insensitive "contains" match of `search` against any of the title
    columns. `%` and `_` typed by the user match themselves, not anything."""
    text = (search or "").strip()
    if not text:
        return None
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return or_(*(column.ilike(f"%{escaped}%", escape="\\") for column in columns))


# the sorts a library page can be read in
LIBRARY_SORTS = {"rank", "score", "title", "title_desc", "added", "year_new", "year_old", "progress"}


def season_progress(model: Any, season_model: Any) -> Any:
    """How far through a show or anime you are, 0 to 100, worked out the way the
    library cards show it: episodes watched over episodes in all its seasons, and
    0 while any season's length is unknown. Done in the query so a page sorted by
    progress already holds the furthest-along titles of the whole library."""
    total = func.sum(season_model.episode_count)
    unknown = func.count().filter(season_model.episode_count.is_(None))
    watched = func.coalesce(func.sum(season_model.episodes_watched), 0)
    return (
        select(
            case(
                (unknown > 0, literal(0.0)),
                (func.coalesce(total, 0) == 0, literal(0.0)),
                else_=watched * 100.0 / total,
            )
        )
        .where(season_model.show_id == model.id)
        .correlate(model)
        .scalar_subquery()
    )


# the groups of Settings > Library, by the statuses every kind of media shares
_BUCKET_STATUSES: dict[str, set[Any]] = {
    "plan": {"WISHLIST", "WATCHLIST"},
    "hold": {"BACKLOG"},
    "watching": {"IN_PROGRESS", "REWATCH"},
    "completed": {"WATCHED", "FAVORITE"},
    "dropped": {"DROPPED"},
}


async def library_statuses(
    db: AsyncSession, user_id: Any, buckets: dict[str, set[Any]]
) -> set[Any]:
    """The statuses the Library tab holds: the groups chosen in Settings ›
    Library (by default everything but Plan to Watch)."""
    from src.core.preferences import load_preferences

    chosen = (await load_preferences(db, user_id))["library_statuses_media"]
    return set().union(*(buckets.get(b, set()) for b in chosen))


def library_order(
    model: Any,
    sort: str | None,
    year_column: Any | None,
    progress: Any | None = None,
    ranked_statuses: set[Any] | None = None,
) -> list[Any]:
    """The order a page is read in. It is the order the library shows, so the first
    page already holds the best of the whole library: a sort done only over the
    titles loaded so far would show the best of the first page, then shuffle as more
    arrived. Every order ends in the id, so a title with the same name as another
    never repeats or goes missing between two pages."""
    if sort == "rank" and ranked_statuses is not None:
        # titles outside the Library have no rank, so they follow the ranked ones
        unranked = case(
            (model.rating_overall.is_(None), 1),
            (model.status.in_(ranked_statuses), 0),
            else_=1,
        )
        return [unranked, model.rating_overall.desc().nulls_last(), model.sort_title, model.id]
    if sort in ("rank", "score"):
        return [model.rating_overall.desc().nulls_last(), model.sort_title, model.id]
    if sort == "title_desc":
        return [model.sort_title.desc(), model.id.desc()]
    if sort == "added":
        return [model.created_at.desc(), model.id]
    if sort in ("year_new", "year_old") and year_column is not None:
        by_year = year_column.desc() if sort == "year_new" else year_column.asc()
        return [by_year.nulls_last(), model.sort_title, model.id]
    if sort == "progress" and progress is not None:
        return [progress.desc(), model.sort_title, model.id]
    return [model.sort_title, model.id]


def _missing_finish(model: Any) -> tuple[ColumnElement[bool], ...]:
    """Finished titles (Completed, which includes favourites) with no finish
    date: they are left off the calendar, the history and the yearly stats
    until one is filled in."""
    return (model.status.in_(["WATCHED", "FAVORITE"]), model.end_date.is_(None))


async def library_page(  # pylint: disable=too-many-arguments,too-many-positional-arguments
    db: AsyncSession,
    model: Any,
    user_id: Any,
    *,
    status_filter: Any,
    favorite: bool | None,
    search_clause: ColumnElement[bool] | None,
    skip: int,
    limit: int,
    status_values: set[Any] | None = None,
    genres: list[str] | None = None,
    genre_match_all: bool = False,
    formats: list[str] | None = None,
    only_unrated: bool = False,
    only_with_note: bool = False,
    missing_finish: bool = False,
    min_score: float | None = None,
    year_column: Any | None = None,
    year_from: int | None = None,
    year_to: int | None = None,
    sort: str | None = None,
    progress_column: Any | None = None,
) -> PaginatedResponse[Any]:
    """One page of a user's library, applying all active filters before pagination.\n\n    The total matching it, how many titles
    sit in each status, and every rated title's rank. The status counts
    follow the favorite flag and the search but not the status filter, so the
    tabs always show what each one would hold."""
    if sort is not None and sort not in LIBRARY_SORTS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid sort.")
    stmt = select(model).where(model.user_id == user_id, model.deleted_at.is_(None))
    if status_filter is not None:
        stmt = stmt.where(model.status == status_filter)
    if favorite is not None:
        stmt = stmt.where(model.favorite == favorite)
    if search_clause is not None:
        stmt = stmt.where(search_clause)
    # an empty choice (nothing ticked for Library) shows nothing, not everything
    if status_values is not None:
        stmt = stmt.where(model.status.in_(status_values))
    if genres:
        genre_clauses = [model.genres.contains([genre]) for genre in genres]
        stmt = stmt.where(*(genre_clauses if genre_match_all else [or_(*genre_clauses)]))
    format_column = getattr(model, "format", None)
    if formats and format_column is not None:
        stmt = stmt.where(format_column.in_(formats))
    if only_unrated:
        stmt = stmt.where(model.rating_overall.is_(None))
    if only_with_note:
        stmt = stmt.where(model.note.is_not(None), func.trim(model.note) != "")
    if missing_finish:
        stmt = stmt.where(*_missing_finish(model))
    if min_score is not None:
        stmt = stmt.where(model.rating_overall >= min_score)
    if year_column is not None:
        if year_from is not None: stmt = stmt.where(year_column >= date(year_from, 1, 1))
        if year_to is not None: stmt = stmt.where(year_column <= date(year_to, 12, 31))

    count_stmt = select(model.status, func.count()).where(
        model.user_id == user_id, model.deleted_at.is_(None)
    )
    if favorite is not None:
        count_stmt = count_stmt.where(model.favorite == favorite)
    if search_clause is not None:
        count_stmt = count_stmt.where(search_clause)
    if genres:
        genre_clauses = [model.genres.contains([genre]) for genre in genres]
        count_stmt = count_stmt.where(*(genre_clauses if genre_match_all else [or_(*genre_clauses)]))
    format_column = getattr(model, "format", None)
    if formats and format_column is not None:
        count_stmt = count_stmt.where(format_column.in_(formats))
    if only_unrated:
        count_stmt = count_stmt.where(model.rating_overall.is_(None))
    if only_with_note:
        count_stmt = count_stmt.where(model.note.is_not(None), func.trim(model.note) != "")
    if missing_finish:
        count_stmt = count_stmt.where(*_missing_finish(model))
    if min_score is not None:
        count_stmt = count_stmt.where(model.rating_overall >= min_score)
    if year_column is not None:
        if year_from is not None: count_stmt = count_stmt.where(year_column >= date(year_from, 1, 1))
        if year_to is not None: count_stmt = count_stmt.where(year_column <= date(year_to, 12, 31))
    counts_result = await db.execute(count_stmt.group_by(model.status))
    status_counts = {row_status.value: count for row_status, count in counts_result.all()}

    total = await db.scalar(select(func.count()).select_from(stmt.subquery()))
    # what counts for a rank is only needed for the ranks and the rank order
    ranked = (
        await library_statuses(db, user_id, _BUCKET_STATUSES)
        if skip == 0 or sort == "rank"
        else None
    )
    stmt = (
        stmt.order_by(*library_order(model, sort, year_column, progress_column, ranked))
        .offset(skip)
        .limit(limit)
    )
    seasons = getattr(model, "seasons", None)
    if seasons is not None:
        # a list sends each season's counts, never its episodes, which would
        # otherwise load with every season and make up most of the wait
        stmt = stmt.options(
            selectinload(seasons).noload(seasons.property.mapper.class_.episodes)
        )
    result = await db.execute(stmt)
    return PaginatedResponse(
        items=list(result.scalars().unique().all()),
        total=total or 0,
        offset=skip,
        limit=limit,
        status_counts=status_counts,
        # the ranks cover the whole library and only change when a rating does, so
        # they come with the first page; the pages after it do not ask again
        score_ranks=(
            await score_ranks(db, model, user_id, ranked) if skip == 0 and ranked else {}
        ),
    )


async def owned_titles(
    db: AsyncSession,
    model: Any,
    user_id: Any,
    *,
    title_columns: list[Any],
    year_column: Any,
    id_columns: dict[str, Any],
) -> list[OwnedTitle]:
    """Every title the user has, a few columns each, so a search can mark the
    ones already in the library without asking again for every result."""
    columns = [model.id, model.status, model.rating_overall, year_column]
    result = await db.execute(
        select(*columns, *title_columns, *id_columns.values()).where(
            model.user_id == user_id, model.deleted_at.is_(None)
        )
    )
    ids_from = len(columns) + len(title_columns)
    return [
        OwnedTitle(
            id=str(row[0]),
            status=row[1].value,
            score=float(row[2]) if row[2] is not None else None,
            year=str(row[3].year) if row[3] else None,
            titles=[t for t in row[len(columns) : ids_from] if t],
            ids=[
                f"{name}:{value}"
                for name, value in zip(id_columns, row[ids_from:], strict=True)
                if value
            ],
        )
        for row in result.all()
    ]


async def soft_delete(db: AsyncSession, row: Any) -> None:
    """Hide a row without removing it, so it can be restored from the trash."""
    row.deleted_at = int(time.time())
    await db.commit()


async def trash_listing(db: AsyncSession, model: Any, user_id: Any) -> list[dict]:
    """A user's deleted rows, most recently deleted first. They are deleted for
    good after the person's chosen number of days (7 unless changed, see
    features/trash/sweep.py), or when restored or purged by hand."""
    result = await db.execute(
        select(model)
        .where(model.user_id == user_id, model.deleted_at.is_not(None))
        .order_by(model.deleted_at.desc())
    )
    return [
        {"id": str(row.id), "title": row.title, "deleted_at": row.deleted_at}
        for row in result.scalars().all()
    ]


async def empty_trash(db: AsyncSession, model: Any, user_id: Any) -> int:
    """Permanently remove everything in a user's trash. Returns how many rows went."""
    rows = (
        (
            await db.execute(
                select(model).where(model.user_id == user_id, model.deleted_at.is_not(None))
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        await db.delete(row)
    await db.commit()
    return len(rows)


def require_deleted(row: Any, label: str) -> None:
    """Restoring and purging only make sense for something in the trash."""
    if row.deleted_at is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"{label} isn't deleted.")


async def restore_row(db: AsyncSession, row: Any, label: str) -> None:
    """Take a row out of the trash."""
    require_deleted(row, label)
    row.deleted_at = None
    await db.commit()


async def purge_row(db: AsyncSession, row: Any, label: str) -> None:
    """Permanently remove a row that is already in the trash."""
    require_deleted(row, label)
    await db.delete(row)
    await db.commit()
