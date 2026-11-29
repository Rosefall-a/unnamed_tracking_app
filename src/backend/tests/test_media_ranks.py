"""Library ranks cover the whole tab being viewed, not just the page or search shown,
and count only that tab's titles so they run 1, 2, 3 with no gaps. They come with the
first page; the pages after it do not send them again."""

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


async def test_a_tab_counts_only_its_own_titles(flow) -> None:
    # a rated wishlist title sits between the two watched ones by score, but it is not
    # in Library, so Library counts 1, 2 and does not skip a number for it
    top = await _add(flow.user_id, "Alpha", "10")
    wished = await _add(flow.user_id, "Bravo", "9", MovieStatus.WISHLIST)
    next_one = await _add(flow.user_id, "Charlie", "8")

    library = (await flow.client.get("/api/movie/list", params={"status_bucket": "library"})).json()
    assert library["score_ranks"] == {top: 1, next_one: 2}

    plan = (await flow.client.get("/api/movie/list", params={"status_bucket": "plan"})).json()
    assert plan["score_ranks"] == {wished: 1}

    everything = (await flow.client.get("/api/movie/list")).json()
    assert everything["score_ranks"] == {top: 1, wished: 2, next_one: 3}
