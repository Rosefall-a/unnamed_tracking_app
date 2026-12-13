# pylint: disable=duplicate-code
# These modules intentionally keep domain/provider-specific logic separate; similar
# structures here represent parallel APIs rather than accidental copy/paste.

"""API routes for managing TV shows and their seasons."""

import asyncio
import logging
import re
import time
from collections.abc import Callable
from datetime import date
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.api.routes.media_common import (
    library_page,
    owned_titles,
    empty_trash,
    purge_row,
    library_statuses,
    restore_row,
    season_progress,
    soft_delete,
    title_search,
    trash_listing,
)
from src.api.schemas.pagination import OwnedTitle, PaginatedResponse
from src.api.schemas.tv_show import (
    EpisodesBulkWatched,
    EpisodeUpdate,
    SeasonCreate,
    SeasonUpdate,
    TVShowCreate,
    TVShowLibraryRead,
    TVShowRead,
    TVShowUpdate,
)
from src.api.routes.media_extras import log_activity, status_change_detail
from src.core.app_integrations import get_or_create_app_integration_settings
from src.core.auth import get_current_user
from src.core.integrations import resolve_integrations
from src.database.models.media_extras import ActivityEventType
from src.database.models.tv_show import TVEpisode, TVSeason, TVShow, TVShowStatus
from src.database.models.user import User
from src.database.session import get_db
from src.features.auto_dates import auto_fill_dates
from src.features.episode_progress import (
    aired_episodes,
    apply_counter,
    counter_from_flags,
    finish_season,
    finish_seasons,
    fully_watched,
    materialize_progress,
)
from src.features.metadata.locked_fields import apply_updates_with_locking, drop_nulls_for_required
from src.features.tv_seasons import check_in_background, is_due
from src.features.metadata.movies.tmdb import TMDBClient
from src.features.metadata.refresh import quick_check_tv_season
from src.features.metadata.tv.episode_sync import fetch_season_episodes
from src.features.metadata.search_utils import cached_search
from src.features.metadata.tv.search import search_tv_metadata
from src.features.metadata.tv.tvdb import TVDBClient

router = APIRouter(prefix="/api/tv", tags=["tv"], dependencies=[Depends(get_current_user)])
logger = logging.getLogger(__name__)

# fields the metadata search's "Apply" button can fill in — the only ones
# worth locking, since nothing else is ever set by that flow
_LOCKABLE_FIELDS = frozenset(
    {
        "title",
        "description",
        "first_air_date",
        "episode_runtime_minutes",
        "creators",
        "genres",
        "poster_url",
        "backdrop_url",
        "tmdb_score",
    }
)


class TVMetadataSearchResponse(BaseModel):
    query: str
    providers: list[str]
    provider_errors: list[str] = []
    results: list[dict]


_LEADING_ARTICLE = re.compile(r"^(a|an|the)\s+", flags=re.IGNORECASE)


def _derive_sort_title(title: str) -> str:
    """'The Wire' -> 'wire' so articles do not affect sort order."""
    return _LEADING_ARTICLE.sub("", title).strip().lower()


async def _get_show_or_404(
    show_id: UUID, db: AsyncSession, user_id: UUID, include_deleted: bool = False
) -> TVShow:
    # populate_existing: a show already in this session's identity map
    # (e.g. loaded earlier in the same request, before a season was just
    # added to it) would otherwise keep its stale, already-cached
    # `seasons` collection instead of picking up the new row
    stmt = (
        select(TVShow)
        .where(TVShow.id == show_id, TVShow.user_id == user_id)
        .execution_options(populate_existing=True)
    )
    if not include_deleted:
        stmt = stmt.where(TVShow.deleted_at.is_(None))
    show = await db.scalar(stmt)
    if show is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Show {show_id} not found"
        )
    return show


async def _get_season_or_404(season_id: UUID, show_id: UUID, db: AsyncSession) -> TVSeason:
    season = await db.scalar(
        select(TVSeason).where(TVSeason.id == season_id, TVSeason.show_id == show_id)
    )
    if season is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Season {season_id} not found"
        )
    return season


@router.get("/metadata/search", response_model=TVMetadataSearchResponse)
async def search_metadata(
    query: str = Query(..., min_length=2, max_length=100),
    limit: int = Query(default=8, ge=1, le=20),
    light: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Search TMDB and OMDb for data that can prefill a new show,
    including its full season list where TMDB has it."""
    del current_user
    app_integrations = resolve_integrations(await get_or_create_app_integration_settings(db))
    try:
        result = await asyncio.to_thread(
            cached_search,
            (
                "tv",
                query.strip().lower(),
                limit,
                light,
                bool(app_integrations.tmdb_api_key),
                bool(app_integrations.omdb_api_key),
            ),
            lambda: search_tv_metadata(
                query.strip(),
                limit,
                app_integrations.tmdb_api_key,
                app_integrations.omdb_api_key,
                light,
            ),
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Metadata providers could not be reached: {exc}",
        ) from exc
    return result


@router.post("/create", response_model=TVShowRead, status_code=status.HTTP_201_CREATED)
async def create_show(
    payload: TVShowCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    """Create a show, optionally bulk-creating its seasons in the same
    transaction if the caller already has a season list (e.g. from a
    metadata search result)."""
    data = payload.model_dump(exclude={"seasons"})
    if not data.get("sort_title"):
        data["sort_title"] = _derive_sort_title(data["title"])

    show = TVShow(**data, user_id=current_user.id)
    db.add(show)
    await db.flush()

    first_season = None
    for season_input in payload.seasons:
        # a new season has no episodes yet; saying so up front means the airing
        # check below can read the list without a database load
        season = TVSeason(**season_input.model_dump(), show_id=show.id, episodes=[])
        db.add(season)
        if first_season is None:
            first_season = season
    # the seasons need their ids before the airing check below adds episodes to one
    await db.flush()

    # Otherwise a freshly-added airing show shows no next-episode date
    # anywhere (countdown, calendar) until the next periodic airing-check
    # pass, up to one airing-check interval later — worth the one
    # extra TVmaze call at creation time so it's there immediately.
    # Best-effort: a slow/unreachable TVmaze never blocks creation.
    if show.external_id and first_season is not None:
        try:
            await quick_check_tv_season(show, first_season, db)
        except Exception:
            logger.exception("Immediate airing check failed for new show %r", show.title)

    await db.commit()
    return await _get_show_or_404(show.id, db, current_user.id)


@router.post("/{show_id}/refresh-airing", response_model=TVShowRead)
async def refresh_airing(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    """Runs the airing check for just this show right now (the background
    loop only comes around every 30 minutes)."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    if not show.external_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This show has no TVmaze id, so its airing schedule can't be checked.",
        )
    if show.seasons:
        await quick_check_tv_season(show, show.seasons[-1], db)
        await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


@router.get("/list", response_model=PaginatedResponse[TVShowLibraryRead])
async def list_shows(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    status_filter: TVShowStatus | None = Query(default=None, alias="status"),
    favorite: bool | None = Query(default=None),
    search: str | None = Query(default=None, description="Case-insensitive title search"),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=200),
    status_bucket: str | None = Query(default=None),
    genre: list[str] = Query(default=[]),
    genre_match_all: bool = Query(default=False),
    format: list[str] = Query(default=[]),
    only_unrated: bool = Query(default=False),
    only_with_note: bool = Query(default=False),
    missing_finish: bool = Query(default=False),
    min_score: float | None = Query(default=None, ge=0, le=10),
    year_from: int | None = Query(default=None, ge=1, le=9999),
    year_to: int | None = Query(default=None, ge=1, le=9999),
    sort: str | None = Query(default=None),
) -> PaginatedResponse[TVShowLibraryRead]:
    """Return one page of the current user's shows and the total matching it."""
    status_values = None
    if status_bucket and status_bucket != "all":
        buckets: dict[str, set] = {
            "plan": {TVShowStatus.WISHLIST, TVShowStatus.WATCHLIST}, "hold": {TVShowStatus.BACKLOG},
            "watching": {TVShowStatus.IN_PROGRESS, TVShowStatus.REWATCH},
            "completed": {TVShowStatus.WATCHED, TVShowStatus.FAVORITE}, "dropped": {TVShowStatus.DROPPED},
        }
        status_values = (
            await library_statuses(db, current_user.id, buckets)
            if status_bucket == "library"
            else buckets.get(status_bucket)
        )
        if status_values is None: raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid status bucket.")
    return await library_page(
        db,
        TVShow,
        current_user.id,
        status_filter=status_filter,
        favorite=favorite,
        search_clause=title_search([TVShow.title], search),
        skip=skip,
        limit=limit,
        status_values=status_values, genres=genre, genre_match_all=genre_match_all,
        formats=format, only_unrated=only_unrated, only_with_note=only_with_note, missing_finish=missing_finish,
        min_score=min_score, year_column=TVShow.first_air_date, year_from=year_from, year_to=year_to,
        sort=sort,
        progress_column=season_progress(TVShow, TVSeason),
    )


_FIRST_CHECK_WAIT_SECONDS = 8


@router.get("/owned", response_model=list[OwnedTitle])
async def list_owned_shows(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[OwnedTitle]:
    """What the user already has, for marking search results."""
    return await owned_titles(
        db,
        TVShow,
        current_user.id,
        title_columns=[TVShow.title],
        year_column=TVShow.first_air_date,
        id_columns={"tvmaze": TVShow.external_id},
    )


@router.get("/get/{show_id}", response_model=TVShowRead)
async def get_show(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    """Return one show by ID, with its seasons. If it has been a while,
    also asks TVmaze in the background whether the show has a new season
    (see features/tv_seasons.py), which shows up the next time it's opened.

    The very first check is waited for, up to a few seconds: it is what adds
    every season after the first, so without it a newly added show opened
    with only Season 1 until the page was reloaded. A slow TVmaze still
    finishes in the background and never holds the page longer than that."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    if is_due(show):
        check = asyncio.create_task(check_in_background(show.id))
        if show.seasons_checked_at is None:
            try:
                await asyncio.wait_for(asyncio.shield(check), timeout=_FIRST_CHECK_WAIT_SECONDS)
            except TimeoutError:
                return show
            # the check saved through its own session; read the show again from
            # scratch so the new seasons and every episode come back loaded
            db.expunge_all()
            show = await _get_show_or_404(show_id, db, current_user.id)
    return show


_COMPLETED = {TVShowStatus.WATCHED, TVShowStatus.FAVORITE}


def aired_counter(show: TVShow) -> Callable[[Any], int | None]:
    """How many episodes of each season have aired, so finishing a show never
    marks one that hasn't. Only the last season can be partway through airing."""
    today, now = date.today(), int(time.time())
    last = show.seasons[-1] if show.seasons else None

    def count(season: Any) -> int | None:
        upcoming = show.next_episode_number if season is last and show.is_airing else None
        return aired_episodes(season, today, now, upcoming)

    return count


async def resume_after_watching(db: AsyncSession, user_id: UUID, show: TVShow) -> None:
    """A Completed show you watch a new episode of is being watched again (a new
    season came out), so it moves to Watching. Re-ticking an episode of a show
    you have fully watched leaves it Completed. Dropped and the rest stay as they are."""
    if show.status not in _COMPLETED or fully_watched(show.seasons):
        return
    if show.status == TVShowStatus.FAVORITE:
        # the old Favorite status doubled as the heart, which must not be lost
        show.favorite = True
    previous = show.status
    show.status = TVShowStatus.IN_PROGRESS
    change = status_change_detail(previous, show.status)
    if change:
        await log_activity(
            db,
            user_id,
            "tv",
            show.id,
            show.title,
            ActivityEventType.STATUS_CHANGED,
            date.today(),
            detail=change,
        )


@router.patch("/update/{show_id}", response_model=TVShowRead)
async def update_show(
    show_id: UUID,
    payload: TVShowUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    """Update a show and keep its derived sort title synchronized."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    previous_status = show.status

    updates = payload.model_dump(exclude_unset=True)

    apply_updates_with_locking(show, updates, _LOCKABLE_FIELDS)

    if "title" in updates and "sort_title" not in updates:
        show.sort_title = _derive_sort_title(show.title)

    if "status" in updates and show.status != previous_status:
        change = status_change_detail(previous_status, show.status)
        if change:
            await log_activity(
                db,
                current_user.id,
                "tv",
                show.id,
                show.title,
                ActivityEventType.STATUS_CHANGED,
                date.today(),
                detail=change,
            )
        # finished means every episode was watched, so the progress says 12/12
        if show.status in _COMPLETED and previous_status not in _COMPLETED:
            marked, _unknown = finish_seasons(
                show.seasons, TVShowStatus.WATCHED, keep=(_COMPLETED), aired=aired_counter(show)
            )
            if marked:
                await log_activity(
                    db,
                    current_user.id,
                    "tv",
                    show.id,
                    show.title,
                    ActivityEventType.EPISODES_WATCHED,
                    date.today(),
                    increment=marked,
                )

    await auto_fill_dates(
        db, current_user.id, request, show, previous_status, sent=updates.keys()
    )

    await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


@router.delete("/delete/{show_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_show(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    """Soft-delete a show by ID (its seasons stay attached, hidden along with it)."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    await soft_delete(db, show)


@router.get("/trash")
async def list_show_trash(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[dict]:
    """Deleted shows, most recently deleted first. No purge job runs
    against these — unlike Game's on-disk folders, a show is just a row
    (plus its seasons/episodes), so there's nothing to clean up and it
    stays here until an admin either restores it or purges it for good."""
    return await trash_listing(db, TVShow, current_user.id)


@router.post("/trash/empty")
async def empty_show_trash(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict[str, int]:
    """Permanently removes everything in the trash."""
    return {"deleted": await empty_trash(db, TVShow, current_user.id)}


@router.post("/{show_id}/restore", response_model=TVShowRead)
async def restore_show(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    show = await _get_show_or_404(show_id, db, current_user.id, include_deleted=True)
    await restore_row(db, show, "Show")
    return await _get_show_or_404(show_id, db, current_user.id)


@router.delete("/{show_id}/purge", status_code=status.HTTP_204_NO_CONTENT)
async def purge_show(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> None:
    """Permanently removes an already-deleted show and its seasons/
    episodes. Only reachable from trash — a show still active must be
    soft-deleted first."""
    show = await _get_show_or_404(show_id, db, current_user.id, include_deleted=True)
    await purge_row(db, show, "Show")


@router.post("/{show_id}/seasons", response_model=TVShowRead, status_code=status.HTTP_201_CREATED)
async def create_season(
    show_id: UUID,
    payload: SeasonCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    show = await _get_show_or_404(show_id, db, current_user.id)
    db.add(TVSeason(**payload.model_dump(), show_id=show.id))
    await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


@router.patch("/{show_id}/seasons/{season_id}", response_model=TVShowRead)
async def update_season(
    show_id: UUID,
    season_id: UUID,
    payload: SeasonUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    show = await _get_show_or_404(show_id, db, current_user.id)
    season = await _get_season_or_404(season_id, show_id, db)

    updates = drop_nulls_for_required(season, payload.model_dump(exclude_unset=True))
    old_counter = season.episodes_watched or 0
    old_status = season.status
    for field, value in updates.items():
        setattr(season, field, value)
    if (
        "status" in updates
        and "episodes_watched" not in updates
        and season.status in _COMPLETED
        and old_status not in _COMPLETED
        and finish_season(season, aired_counter(show)(season))
    ):
        updates["episodes_watched"] = season.episodes_watched

    if "episodes_watched" in updates:
        new_counter = season.episodes_watched or 0
        apply_counter(season, new_counter)
        if new_counter > old_counter:
            # advancing from the library counts as watching, same as
            # checking episodes off on the title page
            await log_activity(
                db,
                current_user.id,
                "tv",
                show.id,
                show.title,
                ActivityEventType.EPISODES_WATCHED,
                date.today(),
                increment=new_counter - old_counter,
            )
            await resume_after_watching(db, current_user.id, show)

    if (season.episodes_watched or 0) > old_counter:
        await auto_fill_dates(db, current_user.id, request, show, show.status, started=True)

    await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


@router.delete("/{show_id}/seasons/{season_id}", response_model=TVShowRead)
async def delete_season(
    show_id: UUID,
    season_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    await _get_show_or_404(show_id, db, current_user.id)
    season = await _get_season_or_404(season_id, show_id, db)
    await db.delete(season)
    await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


async def _get_episode_or_404(episode_id: UUID, season_id: UUID, db: AsyncSession) -> TVEpisode:
    episode = await db.scalar(
        select(TVEpisode).where(TVEpisode.id == episode_id, TVEpisode.season_id == season_id)
    )
    if episode is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=f"Episode {episode_id} not found"
        )
    return episode


@router.get("/{show_id}/seasons/{season_id}/episodes", response_model=TVShowRead)
async def list_episodes(
    show_id: UUID,
    season_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    """Return the season's episodes, syncing them in from TVmaze on the
    very first request (nothing to sync from if the show has no
    `external_id` — it wasn't found via TVmaze, e.g. added by hand).
    Every later call reads straight from the table instead of
    re-fetching."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    season = await _get_season_or_404(season_id, show_id, db)

    if not season.episodes and show.external_id:
        all_episodes, errors = await fetch_season_episodes(show.external_id, season.season_number)
        if not all_episodes and errors:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Could not sync episodes: {'; '.join(errors)}",
            )
        created = []
        for entry in all_episodes:
            raw_air_date = entry.get("air_date")
            row = TVEpisode(
                season_id=season.id,
                episode_number=entry["episode_number"],
                title=entry.get("title"),
                description=entry.get("description"),
                air_date=date.fromisoformat(raw_air_date) if raw_air_date else None,
                runtime_minutes=entry.get("runtime_minutes"),
                still_url=entry.get("still_url"),
            )
            db.add(row)
            created.append(row)
        materialize_progress(season, created)
        # TVmaze often gives a season no count; its episode list is the count
        if season.episode_count is None and created:
            season.episode_count = len(created)
        await db.commit()

    return await _get_show_or_404(show_id, db, current_user.id)


@router.patch("/{show_id}/seasons/{season_id}/episodes/bulk-watched", response_model=TVShowRead)
async def bulk_set_episodes_watched(
    show_id: UUID,
    season_id: UUID,
    payload: EpisodesBulkWatched,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    """Sets `watched` on a whole batch of episodes in one request — see
    the anime version of this route for why. Registered ahead of the
    single-episode PATCH below so the literal path segment
    "bulk-watched" is matched here rather than attempted as an
    `episode_id` UUID."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    season = await _get_season_or_404(season_id, show_id, db)
    ids = set(payload.episode_ids)
    newly_watched = 0
    # progress the counter already held is flagged first, so it is neither
    # lost nor logged again as new
    without_row = materialize_progress(season)
    for episode in season.episodes:
        if episode.id in ids:
            if payload.watched and not episode.watched:
                newly_watched += 1
            episode.watched = payload.watched
    counter_from_flags(season, without_row)
    if newly_watched:
        await log_activity(
            db,
            current_user.id,
            "tv",
            show.id,
            show.title,
            ActivityEventType.EPISODES_WATCHED,
            date.today(),
            increment=newly_watched,
        )
        await resume_after_watching(db, current_user.id, show)
    if newly_watched:
        await auto_fill_dates(db, current_user.id, request, show, show.status, started=True)
    await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


@router.patch("/{show_id}/seasons/{season_id}/episodes/{episode_id}", response_model=TVShowRead)
async def update_episode(
    show_id: UUID,
    season_id: UUID,
    episode_id: UUID,
    payload: EpisodeUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> TVShow:
    show = await _get_show_or_404(show_id, db, current_user.id)
    season = await _get_season_or_404(season_id, show_id, db)
    episode = await _get_episode_or_404(episode_id, season_id, db)

    updates = drop_nulls_for_required(episode, payload.model_dump(exclude_unset=True))
    without_row = 0
    if "watched" in updates:
        # progress the counter already held is flagged first, so it is
        # neither lost nor logged again as new
        without_row = materialize_progress(season)
    newly_watched = updates.get("watched") is True and not episode.watched
    for field, value in updates.items():
        setattr(episode, field, value)
    if "watched" in updates:
        counter_from_flags(season, without_row)

    if newly_watched:
        await log_activity(
            db,
            current_user.id,
            "tv",
            show.id,
            show.title,
            ActivityEventType.EPISODES_WATCHED,
            date.today(),
        )
        await resume_after_watching(db, current_user.id, show)

    if newly_watched:
        await auto_fill_dates(db, current_user.id, request, show, show.status, started=True)

    await db.commit()
    return await _get_show_or_404(show_id, db, current_user.id)


@router.get("/{show_id}/relations")
async def get_show_relations(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """TheTVDB is the only real franchise/relations source for TV shows —
    TMDB has no collection concept outside of movies. Requires its own
    API key (Settings > Metadata Sources); returns an empty, clearly
    unconfigured result rather than an error when it's not set up yet."""
    show = await _get_show_or_404(show_id, db, current_user.id)
    app_integrations = resolve_integrations(await get_or_create_app_integration_settings(db))
    if not app_integrations.tvdb_api_key:
        return {"listName": None, "related": [], "configured": False}
    tvdb_api_key = app_integrations.tvdb_api_key
    try:
        result = await asyncio.to_thread(lambda: TVDBClient(tvdb_api_key).relations(show.title))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=f"TheTVDB could not be reached: {exc}"
        ) from exc
    return {**result, "configured": True}


@router.get("/{show_id}/recommended")
async def get_show_recommended(
    show_id: UUID,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    show = await _get_show_or_404(show_id, db, current_user.id)
    app_integrations = resolve_integrations(await get_or_create_app_integration_settings(db))
    if not app_integrations.tmdb_api_key:
        return {"recommended": [], "configured": False}
    tmdb_api_key = app_integrations.tmdb_api_key
    try:
        recommended = await asyncio.to_thread(
            lambda: TMDBClient(tmdb_api_key).tv_recommendations(show.title)
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=f"TMDB could not be reached: {exc}"
        ) from exc
    return {"recommended": recommended, "configured": True}
