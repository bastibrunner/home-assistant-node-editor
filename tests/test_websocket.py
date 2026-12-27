"""Test the commands of the panel together with the API of Home Assistant."""

from http import HTTPStatus

from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import (
    ClientSessionGenerator,
    WebSocketGenerator,
)

from homeassistant.core import HomeAssistant

PLACES = {"entity:light.x": {"x": 1, "y": 2.5}}
CONFIG = {
    "alias": "Taster",
    "description": "",
    "use_blueprint": {
        "path": "wago750/taster_licht.yaml",
        "input": {"buttons": ["event.taster"], "light": "light.flur"},
    },
}


async def test_places(
    hass: HomeAssistant, editor: MockConfigEntry, hass_ws_client: WebSocketGenerator
) -> None:
    """Places are stored, but an outdated window cannot overwrite them."""
    client = await hass_ws_client(hass)
    save = {"type": "node_editor/save_places", "places": PLACES, "revision": 0}
    await client.send_json_auto_id(save)
    assert (await client.receive_json())["result"] == {"revision": 1}
    await client.send_json_auto_id(save)
    assert (await client.receive_json())["error"]["code"] == "outdated"

    assert await hass.config_entries.async_reload(editor.entry_id)
    await client.send_json_auto_id({"type": "node_editor/load"})
    result = (await client.receive_json())["result"]
    assert result["places"] == PLACES
    assert result["revision"] == 1


async def test_automations(
    hass: HomeAssistant,
    editor: MockConfigEntry,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """An automation is returned exactly as it was sent, so changes are noticed."""
    http = await hass_client()
    response = await http.post("/api/config/automation/config/7", json=CONFIG)
    assert response.status == HTTPStatus.OK

    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "node_editor/load"})
    result = (await client.receive_json())["result"]
    (automation,) = result["automations"]
    assert automation["uid"] == "7"
    assert automation["editable"]
    assert automation["config"] == {"id": "7", **CONFIG}
    response = await http.get("/api/config/automation/config/7")
    assert await response.json() == automation["config"]

    blueprint = result["blueprints"]["wago750/taster_licht.yaml"]
    inputs = {item["key"]: item for item in blueprint["inputs"]}
    assert inputs["buttons"]["required"]
    assert not inputs["buttons"]["output"]
    assert inputs["light"]["output"]
    assert inputs["threshold"]["default"] == 75


async def test_automation_from_yaml(
    hass: HomeAssistant,
    editor: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    monkeypatch,
) -> None:
    """An automation from another file is shown, but cannot be edited."""

    async def config(_hass: HomeAssistant) -> dict:
        return {"automation": [{"id": "paket", **CONFIG}]}

    monkeypatch.setattr("homeassistant.config.async_hass_config_yaml", config)
    await hass.services.async_call("automation", "reload", blocking=True)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "node_editor/load"})
    (automation,) = (await client.receive_json())["result"]["automations"]
    assert automation["uid"] == "paket"
    assert automation["entity_id"] == "automation.taster"
    assert not automation["editable"]
    assert automation["config"]["use_blueprint"] == CONFIG["use_blueprint"]


async def test_broken_file(
    hass: HomeAssistant, editor: MockConfigEntry, hass_ws_client: WebSocketGenerator
) -> None:
    """A broken automations.yaml is reported."""
    with open(hass.config.path("automations.yaml"), "w") as file:  # noqa: ASYNC230
        file.write("- id: [")
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "node_editor/load"})
    assert (await client.receive_json())["result"]["automations_error"]


async def test_yaml(
    hass: HomeAssistant, editor: MockConfigEntry, hass_ws_client: WebSocketGenerator
) -> None:
    """The YAML can be put into a package."""
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {"type": "node_editor/yaml", "automations": [CONFIG]}
    )
    text = (await client.receive_json())["result"]["yaml"]
    assert text.startswith("automation:\n- alias: Taster\n")


async def test_places_of_version_1(
    hass: HomeAssistant,
    editor: MockConfigEntry,
    hass_ws_client: WebSocketGenerator,
    hass_storage: dict,
) -> None:
    """The pages of the first version are replaced by an automatic arrangement."""
    hass_storage["node_editor"] = {
        "version": 1,
        "minor_version": 1,
        "key": "node_editor",
        "data": {"flows": [{"id": "1", "name": "A", "nodes": {}}], "revision": 3},
    }
    assert await hass.config_entries.async_reload(editor.entry_id)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "node_editor/load"})
    result = (await client.receive_json())["result"]
    assert result["places"] == {}
    assert result["revision"] == 3


async def test_used_entities(
    hass: HomeAssistant,
    editor: MockConfigEntry,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """For automations with own steps the editor knows what they use and control."""
    config = {
        "alias": "Eigene",
        "triggers": [{"trigger": "state", "entity_id": "binary_sensor.tuer"}],
        "conditions": [
            {"condition": "state", "entity_id": "sun.sun", "state": "above_horizon"}
        ],
        "actions": [
            {"delay": 1},
            {"action": "light.turn_on", "target": {"entity_id": ["light.a"]}},
            {"action": "light.turn_off", "target": {"entity_id": "all"}},
        ],
    }
    http = await hass_client()
    response = await http.post("/api/config/automation/config/8", json=config)
    assert response.status == HTTPStatus.OK
    await hass.async_block_till_done()
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "node_editor/load"})
    (automation,) = (await client.receive_json())["result"]["automations"]
    assert automation["reads"] == ["binary_sensor.tuer", "sun.sun"]
    assert automation["controls"] == ["light.a"]
