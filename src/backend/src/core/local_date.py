"""The day it is for the person making a request.

The server runs on UTC, so in the evening its date is already the next day
for anyone west of Greenwich. The app sends the device's date with every
change (the X-Local-Date header) and that is used when it is within a day of
the server's; anything else falls back to the server's date."""

from datetime import UTC, date, datetime

from fastapi import Request

LOCAL_DATE_HEADER = "x-local-date"


def client_today(request: Request | None) -> date:
    server = datetime.now(UTC).date()
    raw = request.headers.get(LOCAL_DATE_HEADER) if request is not None else None
    if not raw:
        return server
    try:
        local = date.fromisoformat(raw)
    except ValueError:
        return server
    return local if abs((local - server).days) <= 1 else server
