"""Titles in the Library have one rank, whatever tab, page or search is shown, and
it counts with no gaps. A title outside the Library has none. Ranks come with the first page; the pages after it do not send them again."""

from decimal import Decimal

from src.database.models.movies import Movie, MovieStatus
from src.database.session import SessionLocal
from tests.test_game_files_flow import flow  # noqa: F401  (the fixture)


async def _add(
    user_id, title: str, rating: str | None, status: MovieStatus = MovieStatus.WATCHED
) -> str:
    async with SessionLocal() as db:
        movie = Movie(
            user_id=user_id,
            title=title,
            sort_title=title.lower(),
            status=status,
            rating_overall=Decimal(rating) if rating is not None else None,
        )
        db.add(movie)
        await db.commit()
        return str(movie.id)


async def test_ranks_span_the_library_even_when_searching(flow) -> None:
    ten_a = await _add(flow.user_id, "Alpha", "10")
    ten_b = await _add(flow.user_id, "Bravo", "10")
    nine = await _add(flow.user_id, "Charlie", "9")
    unrated = await _add(flow.user_id, "Delta", None)

    everything = (await flow.client.get("/api/movie/list")).json()
    ranks = everything["score_ranks"]
    assert ranks == {ten_a: 1, ten_b: 2, nine: 3}
    assert unrated not in ranks

    # searching for one title still reports its place in the whole library
    searched = (await flow.client.get("/api/movie/list", params={"search": "Charlie"})).json()
    assert [m["title"] for m in searched["items"]] == ["Charlie"]
    assert searched["score_ranks"][nine] == 3

    # a later page does not repeat them: the first page already gave the whole ranking
    paged = (await flow.client.get("/api/movie/list", params={"skip": 3, "limit": 1})).json()
    assert paged["score_ranks"] == {}


async def test_a_title_has_one_rank_in_every_tab(flow) -> None:
    # the same number in every tab; a rated wishlist title takes none, so the
    # Library counts 1, 2 and never skips a number for it
    top = await _add(flow.user_id, "Alpha", "10")
    await _add(flow.user_id, "Bravo", "9", MovieStatus.WISHLIST)
    next_one = await _add(flow.user_id, "Charlie", "8")
    everywhere = {top: 1, next_one: 2}

    for params in ({}, {"status_bucket": "library"}, {"status_bucket": "plan"}):
        page = (await flow.client.get("/api/movie/list", params=params)).json()
        assert page["score_ranks"] == everywhere

    # sorted by rank, the first page starts at the top of the whole library
    first = (await flow.client.get("/api/movie/list", params={"sort": "rank", "limit": 1})).json()
    assert [m["title"] for m in first["items"]] == ["Alpha"]

    # the ranked titles come first, then the rated one that has no rank
    ordered = (await flow.client.get("/api/movie/list", params={"sort": "rank"})).json()
    assert [m["title"] for m in ordered["items"]] == ["Alpha", "Charlie", "Bravo"]
