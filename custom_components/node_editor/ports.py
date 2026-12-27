"""Find out which inputs of a blueprint are outputs of its node.

Blueprints only know inputs. An input is shown as an output if an action of the
blueprint is aimed at it, for example the light that gets switched.
"""

from collections.abc import Iterator
import re
from typing import Any

from homeassistant.components.blueprint.models import Blueprint
from homeassistant.util.yaml import Input

_WORD = re.compile(r"[A-Za-z_]\w*")


def _mappings(data: Any) -> Iterator[dict[str, Any]]:
    """Yield all mappings at any depth."""
    if isinstance(data, dict):
        yield data
        for value in data.values():
            yield from _mappings(value)
    elif isinstance(data, list):
        for value in data:
            yield from _mappings(value)


def _names(target: Any, variables: dict[str, str]) -> set[str]:
    """Return the inputs in a target, also those used through a variable."""
    if isinstance(target, Input):
        return {target.name}
    if isinstance(target, dict):
        return set().union(*(_names(value, variables) for value in target.values()))
    if isinstance(target, list):
        return set().union(*(_names(value, variables) for value in target))
    if isinstance(target, str) and ("{{" in target or "{%" in target):
        return {variables[word] for word in _WORD.findall(target) if word in variables}
    return set()


def output_inputs(data: dict[str, Any]) -> set[str]:
    """Return the names of the inputs that actions are aimed at."""
    body = {key: value for key, value in data.items() if key != "blueprint"}
    variables = {
        name: value.name
        for mapping in _mappings(body)
        if isinstance(mapping.get("variables"), dict)
        for name, value in mapping["variables"].items()
        if isinstance(value, Input)
    }
    actions = [body[key] for key in ("actions", "action") if key in body]
    found: set[str] = set()
    for step in _mappings(actions):
        if "scene" in step:
            found |= _names(step["scene"], variables)
        if not isinstance(step.get("action", step.get("service")), (str, Input)):
            continue
        found |= _names(step.get("target"), variables)
        found |= _names(step.get("entity_id"), variables)
        if isinstance(step.get("data"), dict):
            found |= _names(step["data"].get("entity_id"), variables)
    return found


def controlled_entities(config: dict[str, Any]) -> set[str]:
    """Return the entities that the actions of an automation are aimed at."""
    found: set[str] = set()
    for step in _mappings([config.get("actions"), config.get("action")]):
        targets = [step.get("scene")]
        if isinstance(step.get("action", step.get("service")), str):
            targets.append(step.get("entity_id"))
            targets.extend(
                part.get("entity_id")
                for part in (step.get("target"), step.get("data"))
                if isinstance(part, dict)
            )
        for target in targets:
            if isinstance(target, str):
                target = target.split(",")
            found.update(name.strip() for name in target or [] if isinstance(name, str))
    return found


def describe_blueprint(blueprint: Blueprint) -> dict[str, Any]:
    """Return what the editor needs to show a blueprint as a node."""
    outputs = output_inputs(blueprint.data)
    inputs = []
    for key, value in blueprint.inputs.items():
        value = value or {}
        description = {
            "key": key,
            "name": value.get("name") or key,
            "description": value.get("description"),
            "selector": value.get("selector") or {"text": {}},
            "required": "default" not in value,
            "output": key in outputs,
        }
        if "default" in value:
            description["default"] = value["default"]
        inputs.append(description)
    return {
        "name": blueprint.name,
        "description": blueprint.metadata.get("description"),
        "inputs": inputs,
    }
