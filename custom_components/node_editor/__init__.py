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
from .flows import FlowStore
from .websocket import async_register_commands

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
STATIC_URL = "/node_editor_static"

type NodeEditorConfigEntry = ConfigEntry[FlowStore]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register what cannot be removed again and so must only be added once."""
    async_register_commands(hass)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(STATIC_URL, str(Path(__file__).parent / "frontend"), False)]
    )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: NodeEditorConfigEntry) -> bool:
    """Load the flows and show the panel."""
    store = FlowStore(hass)
    await store.async_load()
    entry.runtime_data = store
    integration = await async_get_integration(hass, DOMAIN)
    await panel_custom.async_register_panel(
        hass,
        webcomponent_name="node-editor-panel",
        frontend_url_path="node-editor",
        module_url=f"{STATIC_URL}/panel.js?v={integration.version}",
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
    """Delete the flows. The automations stay."""
    await FlowStore(hass).async_remove()
