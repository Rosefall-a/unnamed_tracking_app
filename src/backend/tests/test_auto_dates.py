"""Automatic start and finish dates: only empty dates, only on a real change."""

from datetime import date
from types import SimpleNamespace

from src.features.auto_dates import fill_dates

DAY = date(2026, 12, 12)


def item(status, start=None, end=None):
    return SimpleNamespace(status=status, start_date=start, end_date=end)


def test_starting_fills_the_start_date_only():
    show = item("IN_PROGRESS")
    assert fill_dates(show, "WATCHLIST", DAY) == ["start_date"]
    assert show.start_date == DAY and show.end_date is None


def test_finishing_fills_the_finish_date_only():
    show = item("WATCHED", start=date(2026, 1, 1))
    assert fill_dates(show, "IN_PROGRESS", DAY) == ["end_date"]
    assert show.start_date == date(2026, 1, 1) and show.end_date == DAY


def test_a_movie_finished_in_one_sitting_gets_both():
    movie = item("WATCHED")
    assert fill_dates(movie, "WATCHLIST", DAY, one_sitting=True) == ["start_date", "end_date"]


def test_a_date_already_there_is_never_replaced():
    show = item("WATCHED", start=date(2025, 5, 5), end=date(2025, 6, 6))
    assert fill_dates(show, "IN_PROGRESS", DAY, one_sitting=True) == []
    assert show.end_date == date(2025, 6, 6)


def test_a_date_sent_in_the_same_change_is_left_alone():
    # clearing the finish date while marking Completed keeps it clear
    show = item("WATCHED")
    assert fill_dates(show, "IN_PROGRESS", DAY, sent={"end_date"}) == []


def test_no_change_of_status_fills_nothing():
    assert fill_dates(item("WATCHED"), "WATCHED", DAY) == []
    assert fill_dates(item("IN_PROGRESS"), "IN_PROGRESS", DAY) == []


def test_rewatching_something_finished_does_not_restart_it():
    show = item("REWATCH")
    assert fill_dates(show, "WATCHED", DAY) == []


def test_an_episode_watched_fills_the_start_date():
    show = item("IN_PROGRESS")
    assert fill_dates(show, "IN_PROGRESS", DAY, started=True) == ["start_date"]


def test_enum_statuses_work_too():
    class S:
        def __init__(self, value):
            self.value = value

    show = item(S("WATCHED"))
    assert fill_dates(show, S("IN_PROGRESS"), DAY) == ["end_date"]
