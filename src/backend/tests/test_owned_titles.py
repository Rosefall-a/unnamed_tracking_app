"""The short list of owned titles that marks search results as already in the library."""

import pytest

from tests.test_game_files_flow import flow  # noqa: F401  (the fixture)

CASES = [
    ("movie", {"title": "Heat", "release_date": "1995-12-15"}, []),
    ("tv", {"title": "Severance", "first_air_date": "2022-02-18", "external_id": "44933"}, ["tvmaze:44933"]),
    ("anime", {"title": "Noragami", "first_air_date": "2014-01-05", "external_id": "20447"}, ["mal:20447"]),
]


@pytest.mark.parametrize(("kind", "payload", "ids"), CASES)
async def test_owned_lists_what_is_there_and_drops_what_is_deleted(flow, kind, payload, ids) -> None:  # noqa: F811
    api = f"/api/{kind}"
    created = await flow.client.post(
        f"{api}/create", json={**payload, "status": "WATCHED", "rating_overall": 9}
    )
    assert created.status_code == 201, created.text
    row_id = created.json()["id"]

    owned = (await flow.client.get(f"{api}/owned")).json()
    assert len(owned) == 1
    assert owned[0]["id"] == row_id
    assert payload["title"] in owned[0]["titles"]
    assert owned[0]["status"] == "WATCHED"
    assert owned[0]["score"] == 9
    assert owned[0]["year"] == next(v for k, v in payload.items() if k.endswith("date"))[:4]
    assert owned[0]["ids"] == ids

    await flow.client.delete(f"{api}/delete/{row_id}")
    assert (await flow.client.get(f"{api}/owned")).json() == []
