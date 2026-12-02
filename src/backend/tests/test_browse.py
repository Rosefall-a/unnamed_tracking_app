"""Browsing a provider's catalogue: how pages, filters and failures are handled."""

import pytest

from src.features.metadata import browse
from src.features.metadata.anime.anilist import AniListClient
from src.features.metadata.movies.tmdb import TMDBClient, TMDBError
from tests.test_game_files_flow import flow  # noqa: F401  (the fixture)


def _entry(number: int, **over) -> dict:
    return {
        "id": number,
        "idMal": number + 1000,
        "title": {"english": f"Show {number}", "romaji": f"Romaji {number}"},
        "startDate": {"year": 2010},
        "genres": ["Action"],
        "format": "TV",
        "isAdult": False,
        **over,
    }


def test_a_hundred_anime_come_from_one_request(monkeypatch) -> None:
    asked: list[dict] = []

    def fake(_self, query, variables):
        asked.append({"query": query, **variables})
        return {
            "data": {
                "p0": {"media": [_entry(n) for n in range(50)], "pageInfo": {"hasNextPage": True}},
                "p1": {"media": [_entry(n) for n in range(50, 100)], "pageInfo": {"hasNextPage": True}},
            }
        }

    monkeypatch.setattr(AniListClient, "_post_graphql", fake)
    page = browse.browse_anime({"sort": "popular", "genre": "Action"}, 0)
    assert len(asked) == 1 and len(page["results"]) == 100 and page["next"] == 3
    assert asked[0]["genre"] == "Action"
    # a filter that was not picked is not sent at all
    assert "season" not in asked[0] and "$season" not in asked[0]["query"]
    assert page["results"][0]["title_romaji"] == "Romaji 0"
    assert page["results"][0]["mal_id"] == "1000"


def test_a_studio_reads_on_until_enough_titles_fit(monkeypatch) -> None:
    rounds: list[str] = []

    def fake(_self, query, _variables):
        rounds.append(query)
        start = 100 * (len(rounds) - 1)
        nodes = [_entry(n, startDate={"year": 2010 if n % 50 == 0 else 1999}) for n in range(start, start + 100)]
        return {
            "data": {
                "Studio": {
                    f"p{i}": {"nodes": nodes[i * 25 : i * 25 + 25], "pageInfo": {"hasNextPage": True}}
                    for i in range(4)
                }
            }
        }

    monkeypatch.setattr(AniListClient, "_post_graphql", fake)
    page = browse.browse_anime({"sort": "popular", "studio": 2, "year": 2010}, 0)
    assert len(rounds) == 3
    assert len(page["results"]) == 6
    assert page["next"] == 13


def test_adult_titles_of_a_studio_are_left_out() -> None:
    assert not browse._anime_fits(_entry(1, isAdult=True), {})


@pytest.fixture
def tmdb(monkeypatch):
    asked: list[tuple[str, dict]] = []

    def fake(_self, path, params):
        asked.append((path, params))
        if path.startswith("/genre/"):
            return {"genres": [{"id": 16, "name": "Animation"}]}
        if path.startswith("/collection/"):
            return {
                "parts": [
                    {"id": 2, "title": "Two", "release_date": "1999-11-24", "genre_ids": [16]},
                    {"id": 1, "title": "One", "release_date": "1995-11-22", "genre_ids": [16]},
                ]
            }
        page = int(params["page"])
        return {
            "total_pages": 7,
            "total_results": 140,
            "results": [
                {"id": page * 100 + n, "title": f"Film {page}-{n}", "release_date": "2001-01-01", "genre_ids": [16]}
                for n in range(20)
            ],
        }

    monkeypatch.setattr(TMDBClient, "_get", fake)
    return asked


def test_movies_come_a_hundred_at_a_time_by_studio(tmdb) -> None:
    page = browse.browse_tmdb("movie", "key", {"sort": "rated", "studio": 3}, 0)
    assert len(page["results"]) == 100 and page["total"] == 140 and page["next"] == 6
    assert page["results"][0]["genres"] == ["Animation"]
    discover = [params for path, params in tmdb if path == "/discover/movie"]
    assert {p["with_companies"] for p in discover} == {"3"}
    assert sorted(int(p["page"]) for p in discover) == [1, 2, 3, 4, 5]
    rest = browse.browse_tmdb("movie", "key", {"sort": "popular"}, 6)
    assert len(rest["results"]) == 40 and rest["next"] is None


def test_a_series_comes_whole_and_in_order(tmdb) -> None:
    page = browse.browse_tmdb("movie", "key", {"sort": "popular", "series": 10194}, 0)
    assert [r["title"] for r in page["results"]] == ["One", "Two"]
    assert page["next"] is None


STEAM = """
<a href="https://store.steampowered.com/app/620/Portal_2/" data-ds-appid="620" data-ds-tagids="[1664,4182]" class="search_result_row">
 <span class="title">Portal 2 &amp; more</span>
 <div class="search_released responsive_secondrow"> Apr 18, 2011 </div></a>
<a href="https://store.steampowered.com/app/1/Soon/" data-ds-appid="1" data-ds-tagids="[1664]">
 <span class="title">Soon</span><div class="search_released responsive_secondrow">Q3 2027</div></a>
"""


def test_steam_rows_are_read_without_inventing_dates() -> None:
    first, second = browse.parse_steam_rows(STEAM, {"1664": "Puzzle", "4182": "Singleplayer"})
    assert first["title"] == "Portal 2 & more"
    assert (first["release_date"], first["year"]) == ("2011-04-18", "2011")
    assert first["tags"] == ["Puzzle"]
    assert (second["release_date"], second["year"]) == (None, "2027")


async def test_movies_need_a_key_and_a_failure_never_shows_it(flow, monkeypatch) -> None:  # noqa: F811
    from src.api.routes import browse as routes

    async def no_key(_db):
        return None

    async def a_key(_db):
        return "secret-key"

    monkeypatch.setattr(routes, "_tmdb_key", no_key)
    assert (await flow.client.get("/api/browse/movie/setup")).json() == {"ready": False}
    assert (await flow.client.get("/api/browse/movie")).status_code == 409
    assert (await flow.client.get("/api/browse/anime/setup")).json() == {"ready": True}

    def fail(*_args):
        raise TMDBError("TMDB request failed (401): ...api_key=secret-key")

    monkeypatch.setattr(routes, "_tmdb_key", a_key)
    monkeypatch.setattr(routes.browse, "browse_tmdb", fail)
    refused = await flow.client.get("/api/browse/movie")
    assert refused.status_code == 502
    assert "secret-key" not in refused.text
