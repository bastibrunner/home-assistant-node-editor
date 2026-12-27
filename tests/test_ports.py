"""Test which inputs of a blueprint become outputs of its node."""

import pytest

from custom_components.node_editor.ports import output_inputs
from homeassistant.util.yaml import load_yaml, parse_yaml

from .conftest import BLUEPRINTS


@pytest.mark.parametrize(
    ("name", "outputs"),
    [
        ("taster_licht", {"light", "memory", "motion_timer"}),
        ("taster_licht_timer", {"light", "timer"}),
        ("bewegung_licht", {"light", "timer"}),
        ("taster_rollo", {"shutters"}),
    ],
)
def test_real_blueprints(name: str, outputs: set[str]) -> None:
    """Buttons and conditions are inputs, everything that is switched is an output."""
    assert output_inputs(load_yaml(str(BLUEPRINTS / f"{name}.yaml"))) == outputs


@pytest.mark.parametrize(
    ("actions", "outputs"),
    [
        ("[{action: light.turn_on, target: !input x}]", {"x"}),
        ("[{service: light.turn_on, entity_id: !input x}]", {"x"}),
        ("[{action: light.turn_on, data: {entity_id: [!input x]}}]", {"x"}),
        ("[{scene: !input x}]", {"x"}),
        ("[{if: [], then: [{action: a.b, target: {entity_id: !input x}}]}]", {"x"}),
        ("[{action: light.turn_on, data: {brightness: !input x}}]", set()),
        ("[{wait_for_trigger: [{trigger: state, entity_id: !input x}]}]", set()),
        ("!input x", set()),
    ],
)
def test_actions(actions: str, outputs: set[str]) -> None:
    """Only the target of an action counts."""
    assert output_inputs(parse_yaml(f"actions: {actions}")) == outputs
