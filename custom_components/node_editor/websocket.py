"""Commands for the panel.

Automations are written with the API that the editor of Home Assistant uses too,
so there are only commands for what it does not offer.
"""

from pathlib import Path
from typing import Any

import probatio

from homeassistant.components import websocket_api
from homeassistant.components.automation import DATA_COMPONENT
from homeassistant.components.automation.helpers import async_get_blueprints
from homeassistant.components.blueprint.models import Blueprint
from homeassistant.config import AUTOMATION_CONFIG_PATH
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.yaml import dump, load_yaml

from .const import DOMAIN
from .places import OutdatedPlacesError, PlaceStore
from .ports import controlled_entities, describe_blueprint


@callback
def async_register_commands(hass: HomeAssistant) -> None:
    """Register the commands."""
    websocket_api.async_register_command(hass, ws_load)
    websocket_api.async_register_command(hass, ws_save_places)
    websocket_api.async_register_command(hass, ws_yaml)


def _get_store(hass: HomeAssistant) -> PlaceStore:
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        raise HomeAssistantError("The node editor is not set up")
    return entries[0].runtime_data


def _read_automations(path: str) -> list[dict[str, Any]]:
    """Read the file that the editor of Home Assistant writes to."""
    if not Path(path).is_file():
        return []
    data = load_yaml(path)
    return [item for item in data or [] if isinstance(item, dict)]


def _blueprint_inputs(entity: Any) -> dict[str, Any] | None:
    """Return the config as written; raw_config has the blueprint filled in."""
    return getattr(entity, "raw_blueprint_inputs", None) or getattr(
        entity, "_blueprint_inputs", None
    )


def _used_entities(entity: Any, config: dict[str, Any]) -> dict[str, list[str]]:
    """Return the entities of an automation, for those that are not from a blueprint."""
    # "all" is not an entity
    used = (
        {name for name in entity.referenced_entities if "." in name}
        if entity
        else set()
    )
    controls = controlled_entities(config) & used
    return {"reads": sorted(used - controls), "controls": sorted(controls)}


async def _get_automations(
    hass: HomeAssistant,
) -> tuple[list[dict[str, Any]], str | None]:
    """Return all automations. Those from other YAML files cannot be edited."""
    error = None
    try:
        stored = await hass.async_add_executor_job(
            _read_automations, hass.config.path(AUTOMATION_CONFIG_PATH)
        )
    except HomeAssistantError as err:
        stored = []
        error = str(err)

    entities = {
        entity.unique_id or entity.entity_id: entity
        for entity in hass.data[DATA_COMPONENT].entities
    }
    automations = []
    for config in stored:
        if "id" not in config:
            continue
        uid = str(config["id"])
        entity = entities.pop(uid, None)
        automations.append(
            {
                "uid": uid,
                "entity_id": entity.entity_id if entity else None,
                "config": config,
                "editable": True,
                **_used_entities(entity, config),
            }
        )
    automations.extend(
        {
            "uid": uid,
            "entity_id": entity.entity_id,
            "config": _blueprint_inputs(entity) or entity.raw_config or {},
            "editable": False,
            **_used_entities(entity, entity.raw_config or {}),
        }
        for uid, entity in entities.items()
    )
    return automations, error


@websocket_api.websocket_command({probatio.Required("type"): f"{DOMAIN}/load"})
@websocket_api.require_admin
@websocket_api.async_response
async def ws_load(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Return everything the editor shows."""
    store = _get_store(hass)
    automations, error = await _get_automations(hass)
    blueprints = await async_get_blueprints(hass).async_get_blueprints()
    connection.send_result(
        msg["id"],
        {
            "places": store.places,
            "revision": store.revision,
            "automations": automations,
            "automations_error": error,
            "blueprints": {
                path: describe_blueprint(blueprint)
                if isinstance(blueprint, Blueprint)
                else {"error": str(blueprint)}
                for path, blueprint in blueprints.items()
            },
        },
    )


@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/save_places",
        probatio.Required("revision"): int,
        probatio.Required("places"): {
            str: {
                probatio.Required("x"): probatio.Any(int, float),
                probatio.Required("y"): probatio.Any(int, float),
            }
        },
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_save_places(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Store the positions of the nodes."""
    try:
        revision = await _get_store(hass).async_save(msg["places"], msg["revision"])
    except OutdatedPlacesError as err:
        connection.send_error(msg["id"], "outdated", str(err))
        return
    connection.send_result(msg["id"], {"revision": revision})


@websocket_api.websocket_command(
    {
        probatio.Required("type"): f"{DOMAIN}/yaml",
        probatio.Required("automations"): [dict],
    }
)
@websocket_api.require_admin
@callback
def ws_yaml(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Return automations as YAML, for example to put them into a package."""
    connection.send_result(
        msg["id"], {"yaml": dump({"automation": msg["automations"]})}
    )
