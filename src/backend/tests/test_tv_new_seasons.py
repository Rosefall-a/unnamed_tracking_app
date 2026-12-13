"""Finishing a TV show only marks episodes that have aired, and watching a new
episode of a Completed show moves it back to Watching."""

from datetime import date
from types import SimpleNamespace as NS

from src.database.models.tv_show import TVShowStatus
from src.features.episode_progress import aired_episodes, finish_seasons, fully_watched

TODAY = date(2026, 12, 7)
NOW = 1796600000  # 2026-12-07


def _ep(number, air_date=None, air_at=None, watched=False):
    return NS(episode_number=number, air_date=air_date, air_at=air_at, watched=watched)


def _season(count, watched=0, episodes=(), air_date=None, status=TVShowStatus.IN_PROGRESS):
    return NS(
        episode_count=count,
        episodes_watched=watched,
        episodes=list(episodes),
        air_date=air_date,
        status=status,
    )


def test_aired_counts_episode_dates_and_leaves_undated_ones_out():
    season = _season(
        4,
        episodes=[
            _ep(1, date(2026, 11, 20)),
            _ep(2, date(2026, 11, 27)),
            _ep(3, date(2026, 12, 14)),
            _ep(4),
        ],
    )
    assert aired_episodes(season, TODAY, NOW) == 2


def test_an_exact_air_time_wins_over_the_date():
    season = _season(2, episodes=[_ep(1, air_at=NOW - 60), _ep(2, date(2026, 12, 7), NOW + 3600)])
    assert aired_episodes(season, TODAY, NOW) == 1


def test_a_season_without_rows_uses_its_premiere_and_the_next_episode():
    assert aired_episodes(_season(10, air_date=date(2027, 3, 4)), TODAY, NOW) == 0
    assert aired_episodes(_season(10, air_date=date(2026, 11, 1)), TODAY, NOW, next_number=6) == 5
    assert aired_episodes(_season(10, air_date=date(2020, 1, 1)), TODAY, NOW) is None


def test_finishing_marks_only_aired_episodes_and_keeps_the_airing_season_open():
    done = _season(10, watched=10, air_date=date(2024, 1, 1), status=TVShowStatus.WATCHED)
    airing = _season(
        3,
        watched=0,
        episodes=[
            _ep(1, date(2026, 11, 30)),
            _ep(2, date(2026, 12, 7)),
            _ep(3, date(2026, 12, 14)),
        ],
    )
    coming = _season(8, air_date=date(2027, 5, 1))
    seasons = [done, airing, coming]
    marked, unknown = finish_seasons(
        seasons,
        TVShowStatus.WATCHED,
        keep=(TVShowStatus.WATCHED, TVShowStatus.FAVORITE),
        aired=lambda s: aired_episodes(s, TODAY, NOW),
    )
    assert (marked, unknown) == (2, 0)
    assert airing.episodes_watched == 2
    assert [e.watched for e in airing.episodes] == [True, True, False]
    assert airing.status == TVShowStatus.IN_PROGRESS
    assert coming.episodes_watched == 0 and coming.status == TVShowStatus.IN_PROGRESS


def test_without_a_limit_finishing_works_as_before():
    season = _season(12, watched=3)
    assert finish_seasons([season], TVShowStatus.WATCHED) == (9, 0)
    assert season.episodes_watched == 12 and season.status == TVShowStatus.WATCHED


def test_fully_watched_needs_every_season_to_its_known_end():
    assert fully_watched([_season(10, 10), _season(8, 8)])
    assert not fully_watched([_season(10, 10), _season(8, 1)])
    assert not fully_watched([_season(10, 10), _season(None, 0)])
    assert not fully_watched([])


def test_a_season_with_no_count_finishes_by_its_listed_episodes():
    season = _season(None, episodes=[_ep(n, date(2022, 2, n)) for n in range(1, 10)])
    marked, unknown = finish_seasons(
        [season], TVShowStatus.WATCHED, aired=lambda s: aired_episodes(s, TODAY, NOW)
    )
    assert (marked, unknown) == (9, 0)
    assert season.episodes_watched == 9 and all(e.watched for e in season.episodes)
    assert season.status == TVShowStatus.WATCHED
    assert fully_watched([season])
