"""Run the automations that the panel makes from wires between two entities."""

from datetime import timedelta
import json
from pathlib import Path
import subprocess

import pytest
from pytest_homeassistant_custom_component.common import async_mock_service

from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util


@pytest.fixture(scope="module")
def configs() -> dict:
    """Return the automations from the JavaScript code."""
    script = Path(__file__).parent / "direct_configs.mjs"
    return json.loads(subprocess.check_output(["node", script]))


async def _start(hass: HomeAssistant, config: dict) -> None:
    assert await async_setup_component(hass, "automation", {"automation": config})
    await hass.async_block_till_done()
    assert len(hass.states.async_entity_ids("automation")) == 1
    assert hass.states.get(f"automation.{config['alias']}").state == "on"


async def test_event(hass: HomeAssistant, configs: dict) -> None:
    """Every press counts, but not another gesture or an old event."""
    calls = async_mock_service(hass, "light", "toggle")
    hass.states.async_set("event.taster", "unknown")
    await _start(hass, configs["event"])

    async def press(kind: str, seconds: float) -> int:
        time = dt_util.utcnow() - timedelta(seconds=seconds)
        hass.states.async_set("event.taster", time.isoformat(), {"event_type": kind})
        await hass.async_block_till_done()
        return len(calls)

    assert await press("pressed", 0) == 1
    assert await press("pressed", 0) == 2
    assert await press("double_tap", 0) == 2
    assert await press("pressed", 60) == 2
    hass.states.async_set("event.taster", "unavailable")
    assert await press("pressed", 90) == 2
    assert calls[0].data["entity_id"] == ["light.flur"]


async def test_state(hass: HomeAssistant, configs: dict) -> None:
    """A sensor that becomes available again does not switch anything."""
    calls = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("binary_sensor.tuer", "off")
    await _start(hass, configs["on"])
    for state, count in (
        ("on", 1),
        ("unavailable", 1),
        ("on", 1),
        ("off", 1),
        ("on", 2),
    ):
        hass.states.async_set("binary_sensor.tuer", state)
        await hass.async_block_till_done()
        assert len(calls) == count, state


async def test_timer(hass: HomeAssistant, configs: dict) -> None:
    """Only the own timer counts."""
    calls = async_mock_service(hass, "light", "turn_off")
    await _start(hass, configs["timer"])
    hass.bus.async_fire("timer.finished", {"entity_id": "timer.other"})
    hass.bus.async_fire("timer.finished", {"entity_id": "timer.t"})
    await hass.async_block_till_done()
    assert len(calls) == 1


async def test_button(hass: HomeAssistant, configs: dict) -> None:
    """The first press counts too."""
    calls = async_mock_service(hass, "light", "turn_on")
    hass.states.async_set("input_button.b", "unknown")
    await _start(hass, configs["button"])
    for minute in (1, 2):
        hass.states.async_set("input_button.b", f"2026-01-01T00:0{minute}:00+00:00")
        await hass.async_block_till_done()
    assert len(calls) == 2
