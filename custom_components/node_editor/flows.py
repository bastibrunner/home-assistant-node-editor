"""Stores which nodes are on which flow and where.

The wiring itself is not stored here, it is part of the automations.
"""

from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store

from .const import DOMAIN


class OutdatedFlowsError(HomeAssistantError):
    """The flows were changed in another window."""


class FlowStore:
    """The flows and a number that increases with every change."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Prepare the file."""
        self._store: Store[dict[str, Any]] = Store(hass, 1, DOMAIN)
        self.flows: list[dict[str, Any]] = []
        self.revision = 0

    async def async_load(self) -> None:
        """Read the file."""
        if data := await self._store.async_load():
            self.flows = data["flows"]
            self.revision = data["revision"]

    async def async_save(self, flows: list[dict[str, Any]], revision: int) -> int:
        """Replace the flows if they are based on the current ones."""
        if revision != self.revision:
            raise OutdatedFlowsError("The flows were changed in another window")
        self.flows = flows
        self.revision += 1
        await self._store.async_save({"flows": flows, "revision": self.revision})
        return self.revision

    async def async_remove(self) -> None:
        """Delete the file."""
        await self._store.async_remove()
