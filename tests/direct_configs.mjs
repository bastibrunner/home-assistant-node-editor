// Prints direct automations, so that the Python tests can run them in HA
import { buildDirect, directAction } from "../custom_components/node_editor/frontend/model.js";

const light = (command) => [directAction("light.flur", command)];
console.log(JSON.stringify({
  event: buildDirect("event.taster", "event:pressed", light("toggle"), "event"),
  on: buildDirect("binary_sensor.tuer", "to:on", light("turn_on"), "on"),
  timer: buildDirect("timer.t", "finished", light("turn_off"), "timer"),
  button: buildDirect("input_button.b", "changed", light("turn_on"), "button"),
}));
