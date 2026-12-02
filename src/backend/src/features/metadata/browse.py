"""Browsing a provider's whole catalogue by studio, genre, year and so on, about 100
titles at a time. Results have the shape the normal searches return, so adding one
works the same way. Nothing here touches the database."""

from __future__ import annotations

import html
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Any

import requests

from src.features.metadata.anime.anilist import _MEDIA_FIELDS, AniListClient, _map_media_entry
from src.features.metadata.anime.search import map_anilist_entry
from src.features.metadata.games.steam_tags import is_genre_tag
from src.features.metadata.movies.search import map_tmdb_movie
from src.features.metadata.movies.tmdb import TMDBClient
from src.features.metadata.rate_limit import throttle
from src.features.metadata.tv.search import map_tmdb_show

PAGE = 100


class BrowseError(RuntimeError):
    """A provider could not be browsed; the message is fit to show."""


def _page(results: list[dict[str, Any]], next_cursor: int | None, total: int | None) -> dict[str, Any]:
    return {"results": results, "next": next_cursor, "total": total}


def _unique(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    for r in results:
        if r["title"] and r["provider_id"]:
            seen.setdefault(r["provider_id"], r)
    return list(seen.values())


# ---- anime: AniList ----

_ANIME_SORTS = {
    "popular": ["POPULARITY_DESC"],
    "rated": ["SCORE_DESC", "POPULARITY_DESC"],
    "newest": ["START_DATE_DESC"],
}
_ANIME_EXTRA = "season seasonYear isAdult"
# what AniList allows per page, so one request reads this many pages side by side
_LIST_PAGE = 50
_STUDIO_PAGE = 25
_STUDIO_PAGES = PAGE // _STUDIO_PAGE
# AniList cannot filter one studio's titles, so more pages are read until enough fit
_STUDIO_ROUNDS = 3


def _anime_fits(entry: dict[str, Any], filters: dict[str, Any]) -> bool:
    if entry.get("isAdult"):
        return False
    if filters.get("genre") and filters["genre"] not in (entry.get("genres") or []):
        return False
    if filters.get("season") and entry.get("season") != filters["season"]:
        return False
    if filters.get("format") and entry.get("format") != filters["format"]:
        return False
    if filters.get("year"):
        year = (entry.get("startDate") or {}).get("year") or entry.get("seasonYear")
        return year == filters["year"]
    return True


def _studio_anime(client: AniListClient, filters: dict[str, Any], cursor: int) -> dict[str, Any]:
    sort = _ANIME_SORTS[filters["sort"]]
    found: list[dict[str, Any]] = []
    page = max(1, cursor)
    more = True
    for _ in range(_STUDIO_ROUNDS):
        blocks = "\n".join(
            f"p{i}: media(isMain: true, page: {page + i}, perPage: {_STUDIO_PAGE}, sort: $sort) "
            f"{{ pageInfo {{ hasNextPage }} nodes {{ {_MEDIA_FIELDS} {_ANIME_EXTRA} }} }}"
            for i in range(_STUDIO_PAGES)
        )
        payload = client._post_graphql(  # noqa: SLF001
            f"query ($id: Int, $sort: [MediaSort]) {{ Studio(id: $id) {{ {blocks} }} }}",
            {"id": filters["studio"], "sort": sort},
        )
        studio = (payload.get("data") or {}).get("Studio") or {}
        connections = [studio.get(f"p{i}") or {} for i in range(_STUDIO_PAGES)]
        nodes = [n for c in connections for n in c.get("nodes") or []]
        found += [n for n in nodes if _anime_fits(n, filters)]
        page += _STUDIO_PAGES
        more = bool((connections[-1].get("pageInfo") or {}).get("hasNextPage"))
        if not more or len(found) >= PAGE:
            break
    return _page(_unique([_anime_result(n) for n in found]), page if more else None, None)


def _anime_result(entry: dict[str, Any]) -> dict[str, Any]:
    return map_anilist_entry(_map_media_entry(entry))


def browse_anime(filters: dict[str, Any], cursor: int) -> dict[str, Any]:
    client = AniListClient()
    if filters.get("studio"):
        return _studio_anime(client, filters, cursor)
    # only what was picked is sent: an empty argument would filter by "none"
    arguments: dict[str, tuple[str, str, Any]] = {
        "genre": ("genre", "String", filters.get("genre")),
        "format": ("format", "MediaFormat", filters.get("format")),
        "season": ("season", "MediaSeason", filters.get("season")),
        "year": ("startDate_like", "String", f"{filters['year']}%" if filters.get("year") else None),
    }
    used = {k: v for k, v in arguments.items() if v[2] is not None}
    declared = "".join(f", ${k}: {v[1]}" for k, v in used.items())
    passed = "".join(f", {v[0]}: ${k}" for k, v in used.items())
    page = max(1, cursor)
    pages = PAGE // _LIST_PAGE
    blocks = "\n".join(
        f"p{i}: Page(page: {page + i}, perPage: {_LIST_PAGE}) {{ pageInfo {{ hasNextPage }} "
        f"media(type: ANIME, isAdult: false, sort: $sort{passed}) {{ {_MEDIA_FIELDS} {_ANIME_EXTRA} }} }}"
        for i in range(pages)
    )
    payload = client._post_graphql(  # noqa: SLF001
        f"query ($sort: [MediaSort]{declared}) {{ {blocks} }}",
        {"sort": _ANIME_SORTS[filters["sort"]], **{k: v[2] for k, v in used.items()}},
    )
    data = payload.get("data") or {}
    parts = [data.get(f"p{i}") or {} for i in range(pages)]
    nodes = [n for p in parts for n in p.get("media") or []]
    more = bool((parts[-1].get("pageInfo") or {}).get("hasNextPage"))
    return _page(_unique([_anime_result(n) for n in nodes]), page + pages if more else None, None)


def anime_options(field: str, query: str) -> list[dict[str, Any]]:
    client = AniListClient()
    if field == "studio":
        payload = client._post_graphql(  # noqa: SLF001
            "query ($q: String) { Page(perPage: 10) { studios(search: $q) "
            "{ id name isAnimationStudio } } }",
            {"q": query},
        )
        studios = ((payload.get("data") or {}).get("Page") or {}).get("studios") or []
        # the ones that make anime first: licensors and TV channels share the list
        studios.sort(key=lambda s: not s.get("isAnimationStudio"))
        return [{"id": str(s["id"]), "name": s["name"]} for s in studios]
    if field == "genre":
        payload = client._post_graphql("query { GenreCollection }", {})  # noqa: SLF001
        genres = (payload.get("data") or {}).get("GenreCollection") or []
        return [{"id": g, "name": g} for g in genres if g and g != "Hentai"]
    return []


# ---- movies and TV: TMDB ----

# TMDB sends 20 titles per request
_TMDB_PAGES = PAGE // 20
# and refuses any page after this one
_TMDB_LAST_PAGE = 500


def _tmdb_sort(kind: str, sort: str) -> dict[str, str]:
    if sort == "rated":
        # one 10/10 vote is not the best film there is
        return {"sort_by": "vote_average.desc", "vote_count.gte": "200"}
    if sort == "newest":
        date_field = "primary_release_date" if kind == "movie" else "first_air_date"
        # only what is out already
        return {
            "sort_by": f"{date_field}.desc",
            f"{date_field}.lte": datetime.now().date().isoformat(),
        }
    return {"sort_by": "popularity.desc"}


def _tmdb_result(kind: str, item: dict[str, Any], genres: dict[int, str]) -> dict[str, Any]:
    named = {**item, "genres": [{"name": genres[g]} for g in item.get("genre_ids") or [] if g in genres]}
    if kind == "movie":
        return map_tmdb_movie(TMDBClient.movie_fields(item.get("id"), named, named))
    return map_tmdb_show(TMDBClient.show_fields(item.get("id"), named, named))


def _tmdb_genres(client: TMDBClient, kind: str) -> dict[int, str]:
    payload = client._get(f"/genre/{kind}/list", {})  # noqa: SLF001
    return {g["id"]: g["name"] for g in payload.get("genres") or []}


def browse_tmdb(kind: str, api_key: str, filters: dict[str, Any], cursor: int) -> dict[str, Any]:
    client = TMDBClient(api_key=api_key)
    genres = _tmdb_genres(client, kind)
    if filters.get("series"):
        # a series comes whole, and the other filters narrow it here
        parts = client._get(f"/collection/{int(filters['series'])}", {}).get("parts") or []  # noqa: SLF001
        if filters.get("year"):
            parts = [p for p in parts if (p.get("release_date") or "")[:4] == str(filters["year"])]
        if filters.get("genre"):
            parts = [p for p in parts if int(filters["genre"]) in (p.get("genre_ids") or [])]
        parts.sort(key=lambda p: p.get("release_date") or "9999")
        results = _unique([_tmdb_result(kind, p, genres) for p in parts])
        return _page(results, None, len(results))
    params = {"include_adult": "false", **_tmdb_sort(kind, filters["sort"])}
    if filters.get("studio"):
        params["with_companies"] = str(int(filters["studio"]))
    if filters.get("person") and kind == "movie":
        params["with_people"] = str(int(filters["person"]))
    if filters.get("genre"):
        params["with_genres"] = str(int(filters["genre"]))
    if filters.get("year"):
        name = "primary_release_year" if kind == "movie" else "first_air_date_year"
        params[name] = str(filters["year"])
    start = max(1, cursor)

    def read(page: int) -> dict[str, Any]:
        return client._get(f"/discover/{kind}", {**params, "page": str(page)})  # noqa: SLF001

    first = read(start)
    last = min(int(first.get("total_pages") or 1), _TMDB_LAST_PAGE)
    rest = range(start + 1, min(start + _TMDB_PAGES, last + 1))
    with ThreadPoolExecutor(max_workers=_TMDB_PAGES) as pool:
        pages = [first, *pool.map(read, rest)]
    items = [i for p in pages for i in p.get("results") or []]
    following = start + _TMDB_PAGES
    return _page(
        _unique([_tmdb_result(kind, i, genres) for i in items]),
        following if following <= last else None,
        first.get("total_results"),
    )


def tmdb_options(kind: str, api_key: str, field: str, query: str) -> list[dict[str, Any]]:
    client = TMDBClient(api_key=api_key)
    if field == "genre":
        return [{"id": str(i), "name": n} for i, n in _tmdb_genres(client, kind).items()]
    path = {"studio": "company", "person": "person", "series": "collection"}.get(field)
    if path is None or (kind == "tv" and field != "studio"):
        return []
    payload = client._get(f"/search/{path}", {"query": query})  # noqa: SLF001
    options = []
    for item in (payload.get("results") or [])[:10]:
        note = item.get("origin_country") or item.get("known_for_department")
        name = f"{item['name']} ({note})" if note else item["name"]
        options.append({"id": str(item["id"]), "name": name})
    return options


# ---- games: the Steam store ----

_STEAM_SEARCH = "https://store.steampowered.com/search/results/"
_STEAM_TAGS = "https://store.steampowered.com/tagdata/populartags/english"
_STEAM_IMAGES = "https://cdn.akamai.steamstatic.com/steam/apps"
_STEAM_SORTS = {"popular": None, "rated": "Reviews_DESC", "newest": "Released_DESC"}
_session = requests.Session()
_session.headers.update({"User-Agent": "Mozilla/5.0 (compatible; SteamDataFetcher/1.0)"})
_session_lock = threading.Lock()
_steam_tags: dict[str, str] = {}

_ROW = re.compile(r'<a\s+href="[^"]*"(?P<attrs>[^>]*data-ds-appid="(?P<appid>\d+)"[^>]*)>(?P<body>.*?)</a>', re.S)
_ROW_TITLE = re.compile(r'<span class="title">(.*?)</span>', re.S)
_ROW_DATE = re.compile(r'class="search_released[^"]*">\s*(.*?)\s*</div>', re.S)
_ROW_TAGS = re.compile(r'data-ds-tagids="\[([\d,]*)\]"')


def _steam_get(url: str, params: dict[str, str]) -> Any:
    with _session_lock:
        throttle("steam-store-search", 1.0)
        try:
            response = _session.get(url, params=params, timeout=20)
            response.raise_for_status()
            return response.json()
        except (requests.RequestException, ValueError) as exc:
            raise BrowseError("Steam could not be reached. Try again in a minute.") from exc


def _tag_names() -> dict[str, str]:
    if not _steam_tags:
        for tag in _steam_get(_STEAM_TAGS, {}):
            _steam_tags[str(tag["tagid"])] = tag["name"]
    return _steam_tags


def _steam_date(text: str) -> tuple[str | None, str | None]:
    """The exact date and the year on a store row; "Q3 2026" has no exact date."""
    for pattern in ("%b %d, %Y", "%d %b, %Y"):
        try:
            return datetime.strptime(text, pattern).date().isoformat(), text[-4:]
        except ValueError:
            continue
    year = re.search(r"\b(\d{4})\b", text)
    return None, year.group(1) if year else None


def parse_steam_rows(page: str, names: dict[str, str]) -> list[dict[str, Any]]:
    results = []
    for row in _ROW.finditer(page):
        title = _ROW_TITLE.search(row["body"])
        if not title:
            continue
        appid = row["appid"]
        released, year = _steam_date(
            html.unescape(m.group(1)) if (m := _ROW_DATE.search(row["body"])) else ""
        )
        tags = _ROW_TAGS.search(row["attrs"])
        ids = tags.group(1).split(",") if tags else []
        url = f"https://store.steampowered.com/app/{appid}"
        results.append(
            {
                "provider": "Steam",
                "provider_id": appid,
                "title": html.unescape(title.group(1)).strip(),
                "release_date": released,
                "year": year,
                "poster_url": f"{_STEAM_IMAGES}/{appid}/library_600x900.jpg",
                "header_url": f"{_STEAM_IMAGES}/{appid}/header.jpg",
                "tags": [names[i] for i in ids if i in names and is_genre_tag(names[i])],
                "url": url,
            }
        )
    return results


def browse_steam(filters: dict[str, Any], cursor: int) -> dict[str, Any]:
    start = max(0, cursor)
    # 998 is games: no soundtracks, DLC or videos
    params = {
        "query": "",
        "start": str(start),
        "count": str(PAGE),
        "infinite": "1",
        "category1": "998",
        "l": "english",
        "cc": "us",
    }
    for field in ("developer", "publisher"):
        if filters.get(field):
            params[field] = filters[field]
    if filters.get("genre"):
        params["tags"] = str(int(filters["genre"]))
    if sort := _STEAM_SORTS[filters["sort"]]:
        params["sort_by"] = sort
    names = _tag_names()
    payload = _steam_get(_STEAM_SEARCH, params)
    if not payload.get("success"):
        raise BrowseError("Steam did not answer the search. Try again in a minute.")
    total = int(payload.get("total_count") or 0)
    results = _unique(parse_steam_rows(payload.get("results_html") or "", names))
    if total > start and not results:
        # the page changed shape: say so rather than show an empty studio
        raise BrowseError("Steam's list could not be read.")
    following = start + PAGE
    return _page(results, following if following < total else None, total)


def steam_options(field: str) -> list[dict[str, Any]]:
    if field != "genre":
        return []
    return [
        {"id": i, "name": n}
        for i, n in sorted(_tag_names().items(), key=lambda t: t[1].lower())
        if is_genre_tag(n)
    ]
