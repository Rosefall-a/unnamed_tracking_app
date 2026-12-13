"""Automatic start and finish dates for movies, TV shows and anime.

Only used when the auto_dates preference is on. A date is only ever filled
when it is empty and was not part of the same change, so a date someone typed
is never replaced."""

from collections.abc import Collection
from datetime import date
from typing import Any

WATCHING = {"IN_PROGRESS", "REWATCH"}
FINISHED = {"WATCHED", "FAVORITE"}


def _value(status: Any) -> str | None:
    return None if status is None else str(getattr(status, "value", status))


def fill_dates(
    item: Any,
    previous_status: Any,
    day: date,
    *,
    sent: Collection[str] = (),
    started: bool = False,
    one_sitting: bool = False,
) -> list[str]:
    """Fill item.start_date / item.end_date that are still empty.

    previous_status is the status before the change; item.status is the new one.
    started marks an episode just watched. one_sitting is for a movie, where the
    day you finish it is also the day you started it. Returns the fields filled."""
    before, now = _value(previous_status), _value(item.status)
    filled: list[str] = []

    def fill(field: str) -> None:
        if field in sent or getattr(item, field, None) is not None:
            return
        setattr(item, field, day)
        filled.append(field)

    began = started or (now in WATCHING and before not in WATCHING | FINISHED)
    finished = now in FINISHED and before not in FINISHED
    if began or (finished and one_sitting):
        fill("start_date")
    if finished:
        fill("end_date")
    return filled


async def auto_fill_dates(
    db: Any,
    user_id: Any,
    request: Any,
    item: Any,
    previous_status: Any,
    *,
    sent: Collection[str] = (),
    started: bool = False,
    one_sitting: bool = False,
    day: date | None = None,
) -> list[str]:
    """fill_dates when the person has Automatic dates on, dated with their own
    day (or the day given, for something logged on a chosen date)."""
    from src.core.local_date import client_today
    from src.core.preferences import load_preferences

    if not (await load_preferences(db, user_id)).get("auto_dates"):
        return []
    return fill_dates(
        item,
        previous_status,
        day or client_today(request),
        sent=sent,
        started=started,
        one_sitting=one_sitting,
    )
