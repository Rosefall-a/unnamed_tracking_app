"""The Library tab of films, shows and anime holds the groups chosen in
Settings."""

from src.core.preferences import save_preferences
from src.database.models.movies import Movie, MovieStatus
from src.database.session import SessionLocal
from tests.test_game_files_flow import flow  # noqa: F401  (the fixture)


async def test_the_media_library_tab_follows_the_setting(flow) -> None:  # noqa: F811
    async with SessionLocal() as db:
        for title, status in (
            ("Watched", MovieStatus.WATCHED),
            ("Dropped", MovieStatus.DROPPED),
            ("Planned", MovieStatus.WATCHLIST),
        ):
            db.add(
                Movie(user_id=flow.user_id, title=title, sort_title=title.lower(), status=status)
            )
        await db.commit()

    async def library() -> list[str]:
        r = await flow.client.get("/api/movie/list", params={"status_bucket": "library"})
        assert r.status_code == 200, r.text
        return sorted(m["title"] for m in r.json()["items"])

    # by default everything but Plan to Watch
    assert await library() == ["Dropped", "Watched"]
    async with SessionLocal() as db:
        await save_preferences(db, flow.user_id, {"library_statuses_media": ["completed"]})
    assert await library() == ["Watched"]
    # nothing ticked shows nothing, not everything
    async with SessionLocal() as db:
        await save_preferences(db, flow.user_id, {"library_statuses_media": []})
    assert await library() == []
