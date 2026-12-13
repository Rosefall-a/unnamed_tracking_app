"""The request's own day, from the X-Local-Date header."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from src.core.local_date import client_today


def request(value):
    return SimpleNamespace(headers={} if value is None else {"x-local-date": value})


def test_the_device_date_is_used_when_close_to_the_server_date():
    server = datetime.now(UTC).date()
    yesterday = server - timedelta(days=1)
    assert client_today(request(yesterday.isoformat())) == yesterday


def test_a_missing_or_bad_header_falls_back_to_the_server_date():
    server = datetime.now(UTC).date()
    assert client_today(request(None)) == server
    assert client_today(request("not a date")) == server
    assert client_today(None) == server


def test_a_date_far_from_today_is_not_trusted():
    server = datetime.now(UTC).date()
    assert client_today(request((server - timedelta(days=5)).isoformat())) == server
