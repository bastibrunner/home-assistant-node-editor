// The logic of the editor without any user interface.
//
// A wire is never stored by itself. It is read from the automations:
//  - A blueprint node is an automation with `use_blueprint`. Its wires are the
//    entities in the inputs.
//  - Wires between the channels of two entities are a "direct" automation: one
//    trigger and a list of actions. All wires of one output share an automation.

export const asList = (value) =>
  value === undefined || value === null || value === "" ? [] : Array.isArray(value) ? value : [value];

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && deepEqual(a[key], b[key]));
}

export const domainOf = (entityId) => entityId.split(".")[0];

// ---------------------------------------------------------------- blueprints

/** Whether an input is a port: "entity", "target" or null. */
export function portKind(input) {
  if ("entity" in input.selector) return "entity";
  if ("target" in input.selector) return "target";
  return null;
}

export function acceptsMany(input) {
  return portKind(input) === "target" || Boolean(input.selector.entity?.multiple);
}

/** Whether an entity ({entity_id, attributes, platform}) fits an input. */
export function fits(input, entity) {
  const kind = portKind(input);
  if (!kind) return false;
  const config = input.selector[kind] ?? {};
  if (config.exclude_entities?.includes(entity.entity_id)) return false;
  if (config.include_entities && !config.include_entities.includes(entity.entity_id)) return false;
  let filters = kind === "entity" ? asList(config.filter) : asList(config.entity);
  if (kind === "entity" && !filters.length) filters = [config];
  if (!filters.length) return true;
  return filters.some((filter) => {
    const matches = (wanted, actual) => !asList(wanted).length || asList(wanted).includes(actual);
    const features = asList(filter.supported_features).filter((feature) => typeof feature === "number");
    return (
      matches(filter.domain, domainOf(entity.entity_id)) &&
      matches(filter.integration, entity.platform) &&
      matches(filter.device_class, entity.attributes?.device_class) &&
      matches(filter.unit_of_measurement, entity.attributes?.unit_of_measurement) &&
      (!features.length ||
        features.some((feature) => ((entity.attributes?.supported_features ?? 0) & feature) === feature))
    );
  });
}

export const inputsOf = (config) => config.use_blueprint?.input ?? {};

/** The entities wired to an input. */
export function wiredEntities(input, config) {
  const value = key(inputsOf(config), input.key, input.default);
  const ids = portKind(input) === "target" ? asList(value?.entity_id) : asList(value);
  return ids.filter((id) => typeof id === "string" && /^\w+\.\w+$/.test(id));
}

function key(object, name, fallback) {
  return name in object ? object[name] : fallback;
}

/** Return the config with another value for an input; undefined restores the default. */
export function withInput(config, name, value) {
  const input = { ...inputsOf(config) };
  if (value === undefined) delete input[name];
  else input[name] = value;
  return { ...config, use_blueprint: { ...config.use_blueprint, input } };
}

function withEntities(input, config, ids) {
  if (portKind(input) === "target") {
    const { entity_id: _, ...rest } = inputsOf(config)[input.key] ?? {};
    const value = ids.length ? { ...rest, entity_id: ids } : rest;
    return withInput(config, input.key, Object.keys(value).length ? value : undefined);
  }
  if (!ids.length) return withInput(config, input.key, undefined);
  return withInput(config, input.key, acceptsMany(input) ? ids : ids[0]);
}

/** Wire an entity to an input. An input for a single entity gets a new one. */
export function addEntity(input, config, entityId) {
  const ids = wiredEntities(input, config);
  if (ids.includes(entityId)) return config;
  return withEntities(input, config, acceptsMany(input) ? [...ids, entityId] : [entityId]);
}

export function removeEntity(input, config, entityId) {
  return withEntities(input, config, wiredEntities(input, config).filter((id) => id !== entityId));
}

/** The required inputs without a value. */
export function missingInputs(blueprint, config) {
  return blueprint.inputs.filter((input) => {
    if (!input.required) return false;
    const value = inputsOf(config)[input.key];
    return value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);
  });
}

// ------------------------------------------------------------------ channels

const EVENT_LABELS = {
  pressed: "Kurz gedrückt",
  press: "Gedrückt",
  short_press: "Kurz gedrückt",
  single_press: "Kurz gedrückt",
  double_tap: "Doppelt gedrückt",
  double_press: "Doppelt gedrückt",
  long_press: "Lang gedrückt",
  hold_start: "Halten beginnt",
  hold_end: "Halten endet",
  ring: "Es klingelt",
};

const SENSOR_LABELS = {
  motion: ["Bewegung", "Keine Bewegung"],
  occupancy: ["Belegt", "Frei"],
  presence: ["Anwesend", "Abwesend"],
  door: ["Geöffnet", "Geschlossen"],
  garage_door: ["Geöffnet", "Geschlossen"],
  opening: ["Geöffnet", "Geschlossen"],
  window: ["Geöffnet", "Geschlossen"],
  smoke: ["Rauch", "Kein Rauch"],
  moisture: ["Nass", "Trocken"],
  problem: ["Störung", "Keine Störung"],
};

const ON_OFF = [["to:on", "Geht an"], ["to:off", "Geht aus"]];

const OUTPUTS = {
  light: ON_OFF,
  switch: ON_OFF,
  input_boolean: ON_OFF,
  fan: ON_OFF,
  siren: ON_OFF,
  humidifier: ON_OFF,
  remote: ON_OFF,
  schedule: [["to:on", "Beginnt"], ["to:off", "Endet"]],
  calendar: [["to:on", "Termin beginnt"], ["to:off", "Termin endet"]],
  cover: [["to:open", "Ist offen"], ["to:closed", "Ist geschlossen"]],
  valve: [["to:open", "Ist offen"], ["to:closed", "Ist geschlossen"]],
  lock: [["to:locked", "Verriegelt"], ["to:unlocked", "Entriegelt"]],
  person: [["to:home", "Kommt nach Hause"], ["to:not_home", "Geht weg"]],
  device_tracker: [["to:home", "Kommt nach Hause"], ["to:not_home", "Geht weg"]],
  sun: [["to:above_horizon", "Geht auf"], ["to:below_horizon", "Geht unter"]],
  timer: [["to:active", "Gestartet"], ["finished", "Abgelaufen"]],
  media_player: [["to:playing", "Spielt"], ["to:paused", "Pausiert"], ["to:off", "Geht aus"]],
  alarm_control_panel: [["to:triggered", "Alarm"], ["to:armed_away", "Scharf"], ["to:disarmed", "Unscharf"]],
  button: [["changed", "Gedrückt"]],
  input_button: [["changed", "Gedrückt"]],
  scene: [["changed", "Aktiviert"]],
};

const SWITCHING = [["turn_on", "Einschalten"], ["turn_off", "Ausschalten"], ["toggle", "Umschalten"]];

const INPUTS = {
  light: SWITCHING,
  switch: SWITCHING,
  input_boolean: SWITCHING,
  fan: SWITCHING,
  siren: SWITCHING,
  humidifier: SWITCHING,
  climate: SWITCHING.slice(0, 2),
  remote: SWITCHING,
  cover: [["open_cover", "Öffnen"], ["close_cover", "Schließen"], ["stop_cover", "Anhalten"]],
  valve: [["open_valve", "Öffnen"], ["close_valve", "Schließen"]],
  lock: [["lock", "Verriegeln"], ["unlock", "Entriegeln"]],
  scene: [["turn_on", "Aktivieren"]],
  script: [["turn_on", "Starten"], ["turn_off", "Abbrechen"]],
  button: [["press", "Drücken"]],
  input_button: [["press", "Drücken"]],
  automation: [["trigger", "Auslösen"], ["turn_on", "Aktivieren"], ["turn_off", "Deaktivieren"]],
  timer: [["start", "Starten"], ["cancel", "Abbrechen"], ["pause", "Pausieren"]],
  counter: [["increment", "Hochzählen"], ["decrement", "Herunterzählen"], ["reset", "Zurücksetzen"]],
  media_player: [["media_play", "Abspielen"], ["media_pause", "Pause"], ["turn_off", "Ausschalten"]],
  vacuum: [["start", "Starten"], ["return_to_base", "Zur Station"]],
};

/** What an entity can report. */
export function outputChannels(entityId, attributes = {}) {
  const domain = domainOf(entityId);
  let channels = OUTPUTS[domain];
  if (domain === "event") {
    channels = asList(attributes.event_types).map((type) => [`event:${type}`, EVENT_LABELS[type] ?? type]);
  } else if (domain === "binary_sensor") {
    const [on, off] = SENSOR_LABELS[attributes.device_class] ?? ["Geht an", "Geht aus"];
    channels = [["to:on", on], ["to:off", off]];
  } else if (domain === "select" || domain === "input_select") {
    channels = asList(attributes.options).map((option) => [`to:${option}`, option]);
  }
  return (channels ?? [["changed", "Ändert sich"]]).map(([name, label]) => ({ name, label }));
}

const ONLY_REPORTING = ["binary_sensor", "sensor", "event", "person", "device_tracker", "sun", "zone", "weather", "calendar", "schedule"];

/** Whether a blueprint can do something with an entity. */
export const isControllable = (entityId) => !ONLY_REPORTING.includes(domainOf(entityId));

const DOMAIN_LABELS = {
  alarm_control_panel: "Alarmanlage", binary_sensor: "Melder", button: "Knopf", calendar: "Kalender", camera: "Kamera",
  climate: "Klima", conversation: "Sprachassistent", counter: "Zähler", cover: "Rollo", device_tracker: "Gerät (Standort)", event: "Taster / Ereignis",
  fan: "Ventilator", input_boolean: "Schalter-Helfer", input_button: "Knopf-Helfer", input_datetime: "Zeit-Helfer",
  input_number: "Zahl-Helfer", input_select: "Auswahl-Helfer", input_text: "Text-Helfer", light: "Licht", lock: "Schloss",
  media_player: "Medien", number: "Zahl", person: "Person", remote: "Fernbedienung", scene: "Szene", schedule: "Zeitplan",
  script: "Skript", select: "Auswahl", sensor: "Sensor", siren: "Sirene", sun: "Sonne", switch: "Schalter", timer: "Timer",
  todo: "Aufgaben", update: "Update", vacuum: "Saugroboter", valve: "Ventil", weather: "Wetter", zone: "Zone",
};

export const domainLabel = (domain) => DOMAIN_LABELS[domain] ?? domain;

/** What an entity can be told to do. */
export function inputChannels(entityId) {
  return (INPUTS[domainOf(entityId)] ?? []).map(([name, label]) => ({ name, label }));
}

// -------------------------------------------------------- direct automations

const MISSING = ["unavailable", "unknown"];

/** Trigger and conditions for an output. */
function source(entityId, channel) {
  if (channel === "finished") {
    return {
      triggers: [{ trigger: "event", event_type: "timer.finished", event_data: { entity_id: entityId } }],
      conditions: [],
    };
  }
  if (channel.startsWith("event:")) {
    return {
      triggers: [{ trigger: "state", entity_id: entityId, not_to: MISSING }],
      conditions: [
        { condition: "state", entity_id: entityId, attribute: "event_type", state: channel.slice(6) },
        {
          // After a reconnection the last event appears again, but it is an old one
          condition: "template",
          value_template:
            "{{ trigger.from_state is not none and trigger.from_state.state != trigger.to_state.state " +
            "and (now() - as_datetime(trigger.to_state.state)).total_seconds() < 5 }}",
        },
      ],
    };
  }
  if (channel.startsWith("to:")) {
    return {
      triggers: [{ trigger: "state", entity_id: entityId, not_from: MISSING, to: channel.slice(3) }],
      conditions: [],
    };
  }
  // A button that was never pressed is unknown, so its first press starts from there
  return {
    triggers: [{ trigger: "state", entity_id: entityId, not_from: ["unavailable"], not_to: MISSING }],
    conditions: [],
  };
}

export function directAction(entityId, channel) {
  return { action: `${domainOf(entityId)}.${channel}`, target: { entity_id: entityId } };
}

export function buildDirect(entityId, channel, actions, alias) {
  return {
    alias,
    description: "",
    ...source(entityId, channel),
    actions,
    mode: "queued",
  };
}

/**
 * Read a direct automation: {entity, channel, wires: [{entity, channel, data}]}.
 * Returns null for everything that wires cannot show completely.
 */
export function parseDirect(config) {
  const known = ["id", "alias", "description", "triggers", "conditions", "actions", "mode"];
  if (Object.keys(config).some((name) => !known.includes(name))) return null;
  const { triggers, conditions, actions } = config;
  if (!Array.isArray(triggers) || triggers.length !== 1 || !Array.isArray(actions) || !actions.length) return null;
  const [trigger] = triggers;
  const entity = trigger?.trigger === "event" ? trigger.event_data?.entity_id : trigger?.entity_id;
  if (typeof entity !== "string") return null;

  let channel = "changed";
  if (trigger.trigger === "event") channel = "finished";
  else if (typeof trigger.to === "string") channel = `to:${trigger.to}`;
  else if (conditions?.[0]?.attribute === "event_type") channel = `event:${conditions[0].state}`;
  const expected = source(entity, channel);
  if (!deepEqual(triggers, expected.triggers) || !deepEqual(conditions ?? [], expected.conditions)) return null;

  const wires = [];
  for (const step of actions) {
    const target = step?.target?.entity_id;
    if (typeof target !== "string" || typeof step.action !== "string") return null;
    const [domain, name] = step.action.split(".");
    const { data, ...rest } = step;
    if (
      domain !== domainOf(target) ||
      !inputChannels(target).some((input) => input.name === name) ||
      !deepEqual(rest, directAction(target, name))
    ) {
      return null;
    }
    wires.push({ entity: target, channel: name, data });
  }
  return { entity, channel, wires };
}

/** What an automation is shown as. */
export function kindOf(config, blueprints) {
  if (config.use_blueprint) return blueprints[config.use_blueprint.path]?.inputs ? "blueprint" : "other";
  return parseDirect(config) ? "direct" : "other";
}

// --------------------------------------------------------------------- wires

/**
 * All wires of an automation. A port is {node, side, name}, where the name is
 * "entity" for the entity itself, "ch:…" for a channel and "in:…" for an input.
 * An automation with steps of its own has the ports "reads" and "controls",
 * its wires only show which entities it uses.
 */
export function wiresOf({ uid, config, reads = [], controls = [] }, blueprints) {
  const kind = kindOf(config, blueprints);
  if (kind === "direct") {
    const { entity, channel, wires } = parseDirect(config);
    return wires.map((wire, index) => ({
      id: `${uid}|${index}`,
      uid,
      index,
      from: { node: `entity:${entity}`, side: "out", name: `ch:${channel}` },
      to: { node: `entity:${wire.entity}`, side: "in", name: `ch:${wire.channel}` },
    }));
  }
  const node = `automation:${uid}`;
  if (kind === "other") {
    return [
      ...reads.map((entity) => ({
        id: `${uid}|reads|${entity}`, uid, entity, shownOnly: true,
        from: { node: `entity:${entity}`, side: "out", name: "entity" },
        to: { node, side: "in", name: "reads" },
      })),
      ...controls.map((entity) => ({
        id: `${uid}|controls|${entity}`, uid, entity, shownOnly: true,
        from: { node, side: "out", name: "controls" },
        to: { node: `entity:${entity}`, side: "in", name: "entity" },
      })),
    ];
  }
  return blueprints[config.use_blueprint.path].inputs.filter(portKind).flatMap((input) =>
    wiredEntities(input, config).map((entity) => {
      const own = { node, side: input.output ? "out" : "in", name: `in:${input.key}` };
      const other = { node: `entity:${entity}`, side: input.output ? "in" : "out", name: "entity" };
      return {
        id: `${uid}|${input.key}|${entity}`,
        uid,
        input: input.key,
        entity,
        from: input.output ? own : other,
        to: input.output ? other : own,
      };
    }),
  );
}

/**
 * Check whether two ports can be connected, in any order.
 * Returns {from, to} or {reason}. `lookup` has inputOf(port) and entity(id).
 */
export function matchPorts(a, b, lookup) {
  if (a.node === b.node) return { reason: "Eine Node lässt sich nicht mit sich selbst verbinden" };
  if (a.side === b.side) {
    return { reason: a.side === "out" ? "Beides sind Ausgänge" : "Beides sind Eingänge" };
  }
  const [from, to] = a.side === "out" ? [a, b] : [b, a];
  const ofEntity = (port) => port.node.startsWith("entity:");
  if (ofEntity(from) && ofEntity(to)) {
    if (from.name === "entity" || to.name === "entity") {
      return { reason: "Zwei Entitäten werden über ihre Kanäle verbunden", expand: [from.node, to.node] };
    }
    return { from, to };
  }
  if (!ofEntity(from) && !ofEntity(to)) return { reason: "Zwischen zwei Blueprints gehört eine Entität" };
  const [own, other] = ofEntity(from) ? [to, from] : [from, to];
  if (other.name !== "entity") {
    return { reason: "An einen Blueprint gehört die ganze Entität, also der Anschluss neben ihrem Namen" };
  }
  if (!own.name.startsWith("in:")) return { reason: "Diese Automatisierung hat eigene Schritte und lässt sich hier nicht ändern" };
  const input = lookup.inputOf(own);
  if (!input || !fits(input, lookup.entity(other.node.slice(7)))) {
    return { reason: `Diese Entität passt nicht zu „${input?.name ?? "?"}“` };
  }
  return { from, to };
}
