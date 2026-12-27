"""Add the node editor; there is nothing to configure."""

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN


class NodeEditorConfigFlow(ConfigFlow, domain=DOMAIN):
    """Ask only for a confirmation."""

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Create the entry."""
        if user_input is None:
            return self.async_show_form(step_id="user")
        return self.async_create_entry(title="Node-Editor", data={})
