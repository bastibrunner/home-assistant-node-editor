"""Stores where nodes were moved to.

The wiring itself is not stored here, it is part of the automations. Nodes that
were never moved have no place, the panel arranges them.
"""

from typing import Any, override

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store

from .const import DOMAIN

type Places = dict[str, dict[str, float]]


class OutdatedPlacesError(HomeAssistantError):
    """The places were changed in another window."""


class _Store(Store[dict[str, Any]]):
    """The file; version 1 had several pages with places of their own."""

    @override
    async def _async_migrate_func(
        self, old_major_version: int, old_minor_version: int, old_data: dict[str, Any]
    ) -> dict[str, Any]:
        """Start with an automatic arrangement, the pages would lie on top of each other."""
        return {"places": {}, "revision": old_data["revision"]}


class PlaceStore:
    """The places and a number that increases with every change."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Prepare the file."""
        self._store = _Store(hass, 2, DOMAIN)
        self.places: Places = {}
        self.revision = 0

    async def async_load(self) -> None:
        """Read the file."""
        if data := await self._store.async_load():
            self.places = data["places"]
            self.revision = data["revision"]

    async def async_save(self, places: Places, revision: int) -> int:
        """Replace the places if they are based on the current ones."""
        if revision != self.revision:
            raise OutdatedPlacesError("The places were changed in another window")
        self.places = places
        self.revision += 1
        await self._store.async_save({"places": places, "revision": self.revision})
        return self.revision

    async def async_remove(self) -> None:
        """Delete the file."""
        await self._store.async_remove()
