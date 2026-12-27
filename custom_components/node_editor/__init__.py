"""Graphical editor that wires entities and blueprints together."""

from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType
from homeassistant.loader import async_get_integration

from .const import DOMAIN
from .places import PlaceStore
from .websocket import async_register_commands

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type NodeEditorConfigEntry = ConfigEntry[PlaceStore]


async def _async_static_url(hass: HomeAssistant) -> str:
    """Return a path with the version, so browsers never mix files of two versions."""
    integration = await async_get_integration(hass, DOMAIN)
    return f"/node_editor_static/{integration.version}"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register what cannot be removed again and so must only be added once."""
    async_register_commands(hass)
    url = await _async_static_url(hass)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(url, str(Path(__file__).parent / "frontend"), False)]
    )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: NodeEditorConfigEntry) -> bool:
    """Load the places and show the panel."""
    store = PlaceStore(hass)
    await store.async_load()
    entry.runtime_data = store
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name="node-editor-panel",
        frontend_url_path="node-editor",
        module_url=f"{await _async_static_url(hass)}/panel.js",
        sidebar_title="Node-Editor",
        sidebar_icon="mdi:graph-outline",
        require_admin=True,
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: NodeEditorConfigEntry) -> bool:
    """Remove the panel."""
    frontend.async_remove_panel(hass, "node-editor")
    return True


async def async_remove_entry(hass: HomeAssistant, entry: NodeEditorConfigEntry) -> None:
    """Delete the places. The automations stay."""
    await PlaceStore(hass).async_remove()
