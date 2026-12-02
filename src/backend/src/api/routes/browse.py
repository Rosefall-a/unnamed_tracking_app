"""Browse a provider's catalogue from Bulk add: by studio, genre, year and so on."""

import asyncio
import logging
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.app_integrations import get_or_create_app_integration_settings
from src.core.auth import get_current_user
from src.core.integrations import resolve_integrations
from src.database.models.user import User
from src.database.session import get_db
from src.features.metadata import browse
from src.features.metadata.anime.anilist import AniListError
from src.features.metadata.movies.search import map_tmdb_movie
from src.features.metadata.movies.tmdb import TMDBClient, TMDBError
from src.features.metadata.search_utils import cached_search
from src.features.metadata.tv.search import map_tmdb_show
from src.features.metadata.tv.tvmaze import TVMazeClient

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/browse", tags=["browse"])

Kind = Literal["anime", "movie", "tv", "game"]


class BrowsePage(BaseModel):
    results: list[dict]
    # pass it back for the titles after these; null when there are no more
    next: int | None = None
    # how many fit the filters, when the provider says
    total: int | None = None


class BrowseOption(BaseModel):
    id: str
    name: str


class BrowseSetup(BaseModel):
    # false when the server has no key for the provider this kind needs
    ready: bool


async def _tmdb_key(db: AsyncSession) -> str | None:
    return resolve_integrations(await get_or_create_app_integration_settings(db)).tmdb_api_key


async def _needed_key(kind: str, db: AsyncSession) -> str:
    if kind not in ("movie", "tv"):
        return ""
    key = await _tmdb_key(db)
    if not key:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Browsing movies and TV needs a TMDB key in Server settings.",
        )
    return key


async def _ask(key: tuple, call: Any) -> Any:
    """Runs a provider call off the event loop and turns its failure into a message.
    A provider's own text can hold the request address, key included, so it is
    never passed on."""
    try:
        return await asyncio.to_thread(cached_search, key, call)
    except (AniListError, browse.BrowseError) as exc:
        detail = str(exc)
    except TMDBError as exc:
        text = str(exc)
        detail = "TMDB could not be reached."
        if "(401)" in text:
            detail = "TMDB turned down the key in Server settings."
        elif "(429)" in text:
            detail = "TMDB is asking for a pause. Try again in a minute."
    except Exception:
        logger.exception("Browse failed")
        detail = "The list could not be loaded."
    raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail)


@router.get("/{kind}/setup", response_model=BrowseSetup)
async def browse_setup(
    kind: Kind,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BrowseSetup:
    del current_user
    return BrowseSetup(ready=kind not in ("movie", "tv") or bool(await _tmdb_key(db)))


@router.get("/{kind}/options", response_model=list[BrowseOption])
async def browse_options(
    kind: Kind,
    field: Literal["studio", "person", "series", "genre"] = Query(),
    query: str = Query(default="", max_length=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[dict]:
    """The genres, or the studios, people and series whose name matches."""
    del current_user
    text = query.strip()
    if field != "genre" and len(text) < 2:
        return []
    api_key = await _needed_key(kind, db)

    def call() -> dict[str, Any]:
        if kind == "anime":
            found = browse.anime_options(field, text)
        elif kind == "game":
            found = browse.steam_options(field)
        else:
            found = browse.tmdb_options(kind, api_key, field, text)
        return {"options": found}

    return (await _ask(("browse-options", kind, field, text.lower(), api_key), call))["options"]


@router.get("/{kind}/details/{tmdb_id}", response_model=dict)
async def browse_details(
    kind: Literal["movie", "tv"],
    tmdb_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Everything TMDB has on exactly this title, in the shape a search returns."""
    del current_user
    api_key = await _needed_key(kind, db)

    def call() -> dict[str, Any]:
        client = TMDBClient(api_key=api_key)
        if kind == "movie":
            return map_tmdb_movie(client.movie(tmdb_id))
        show = client.show(tmdb_id)
        result = map_tmdb_show(show)
        # episode dates come from TVmaze, so its id for the same show is kept
        result["tvmaze_id"] = TVMazeClient().find_id(
            tvdb_id=show.get("tvdb_id"), imdb_id=show.get("imdb_id")
        )
        return result

    return await _ask(("browse-details", kind, tmdb_id, api_key), call)


@router.get("/{kind}", response_model=BrowsePage)
async def browse_titles(
    kind: Kind,
    cursor: int = Query(default=0, ge=0, le=50000),
    sort: Literal["popular", "rated", "newest"] = Query(default="popular"),
    studio: int | None = Query(default=None, ge=1),
    person: int | None = Query(default=None, ge=1),
    series: int | None = Query(default=None, ge=1),
    genre: str | None = Query(default=None, max_length=50),
    year: int | None = Query(default=None, ge=1870, le=2100),
    season: Literal["WINTER", "SPRING", "SUMMER", "FALL"] | None = Query(default=None),
    format: Literal["TV", "TV_SHORT", "MOVIE", "SPECIAL", "OVA", "ONA", "MUSIC"] | None = Query(
        default=None
    ),
    developer: str | None = Query(default=None, max_length=100),
    publisher: str | None = Query(default=None, max_length=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """About 100 titles that fit, and where the next ones start."""
    del current_user
    if kind != "anime" and genre and not genre.isdigit():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown genre.")
    api_key = await _needed_key(kind, db)
    filters = {
        "sort": sort,
        "studio": studio,
        "person": person,
        "series": series,
        "genre": genre or None,
        "year": year,
        "season": season,
        "format": format,
        "developer": (developer or "").strip() or None,
        "publisher": (publisher or "").strip() or None,
    }

    def call() -> dict[str, Any]:
        if kind == "anime":
            return browse.browse_anime(filters, cursor)
        if kind == "game":
            return browse.browse_steam(filters, cursor)
        return browse.browse_tmdb(kind, api_key, filters, cursor)

    return await _ask(("browse", kind, cursor, api_key, *filters.values()), call)
