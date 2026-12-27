import {
  addEntity, buildDirect, deepEqual, directAction, domainOf, fits, inputChannels, inputsOf, isControllable, kindOf,
  matchPorts, missingInputs, outputChannels, parseDirect, portKind, removeEntity, wiredEntities,
  wiresOf, withInput,
} from "./model.js";
import style from "./style.js";

const NODE_WIDTH = 230;
const clone = (value) => structuredClone(value);
const newId = (() => {
  let last = 0;
  return () => String((last = Math.max(Date.now(), last + 1)));
})();

/** Create an element. Text is always inserted as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (name === "class" || name.startsWith("data-") || name.startsWith("aria-")) element.setAttribute(name, value);
    else element[name] = value;
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

function svg(tag, props = {}, ...children) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(props)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

const errorText = (error) => error?.body?.message ?? error?.message ?? String(error?.error ?? error);

/** HA only loads its input fields when they are needed; a card editor needs them. */
async function loadSelectors() {
  if (customElements.get("ha-selector")) return true;
  try {
    const helpers = await window.loadCardHelpers();
    const card = await helpers.createCardElement({ type: "button" });
    await card.constructor.getConfigElement();
  } catch {
    // Checked below
  }
  return Boolean(customElements.get("ha-selector"));
}

// Outlives the panel, so unsaved changes survive a visit to another page of HA
const store = {
  loaded: false, flows: [], savedFlows: [], revision: 0, automations: new Map(), blueprints: {},
  flowId: null, undo: [], views: {},
};

class NodeEditorPanel extends HTMLElement {
  #hass;
  #selection = null; // {node} or {wire}
  #paletteKind = "entities";
  #query = "";
  #wiring = null;
  #shownStates = new Map();
  #selectors = [];
  #saving = false;

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  // -------------------------------------------------------------- lifecycle

  set hass(hass) {
    const first = !this.#hass;
    this.#hass = hass;
    if (this.menuButton) this.menuButton.hass = hass;
    for (const selector of this.#selectors) selector.hass = hass;
    if (first) this.#start();
    else this.#updateStates();
  }

  set narrow(narrow) {
    this.isNarrow = narrow;
    if (this.menuButton) this.menuButton.narrow = narrow;
  }

  connectedCallback() {
    window.addEventListener("keydown", this.#onKey);
    window.addEventListener("beforeunload", this.#onUnload);
  }

  disconnectedCallback() {
    window.removeEventListener("keydown", this.#onKey);
    window.removeEventListener("beforeunload", this.#onUnload);
  }

  async #start() {
    this.#buildFrame();
    try {
      if (!store.loaded || !this.#isDirty()) await this.#load();
      await this.#hasSize();
      this.#render();
    } catch (error) {
      this.canvas.append(h("div", { class: "empty" }, `Laden fehlgeschlagen: ${errorText(error)}`));
    }
  }

  /** Wires are drawn between measured ports, and HA sets hass before it shows the panel. */
  #hasSize() {
    return new Promise((resolve) => {
      const observer = new ResizeObserver(() => {
        if (!this.canvas.clientWidth) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(this.canvas);
    });
  }

  async #load() {
    const data = await this.#hass.callWS({ type: "node_editor/load" });
    store.automations = new Map(
      data.automations.map(({ uid, entity_id, config, editable }) => [
        uid,
        { uid, entityId: entity_id, config, original: config, editable, deleted: false },
      ]),
    );
    store.blueprints = data.blueprints;
    store.flows = data.flows.length ? clone(data.flows) : [{ id: newId(), name: "Flow 1", nodes: {} }];
    store.revision = data.revision;
    store.undo = [];
    if (!store.flows.some((flow) => flow.id === store.flowId)) store.flowId = store.flows[0].id;
    for (const flow of store.flows) this.#placeMissing(flow);
    store.savedFlows = clone(store.flows);
    store.loaded = true;
    if (data.automations_error) this.#toast(`automations.yaml ist nicht lesbar: ${data.automations_error}`);
  }

  // ------------------------------------------------------------------- data

  get #flow() {
    return store.flows.find((flow) => flow.id === store.flowId);
  }

  #entity(entityId) {
    const state = this.#hass.states[entityId];
    return { entity_id: entityId, attributes: state?.attributes ?? {}, platform: this.#hass.entities?.[entityId]?.platform };
  }

  #entityName(entityId) {
    return this.#hass.states[entityId]?.attributes.friendly_name ?? entityId;
  }

  #automationsOn(flow) {
    return Object.keys(flow.nodes)
      .filter((node) => node.startsWith("automation:"))
      .map((node) => store.automations.get(node.slice(11)))
      .filter((automation) => automation && !automation.deleted);
  }

  #wires(flow = this.#flow) {
    return this.#automationsOn(flow).flatMap(({ uid, config }) => wiresOf(uid, config, store.blueprints));
  }

  #blueprintOf(automation) {
    return store.blueprints[automation.config.use_blueprint?.path];
  }

  #inputOf = (port) => {
    const automation = store.automations.get(port.node.slice(11));
    return this.#blueprintOf(automation)?.inputs.find((input) => `in:${input.key}` === port.name);
  };

  #match(a, b) {
    return matchPorts(a, b, { inputOf: this.#inputOf, entity: (id) => this.#entity(id) });
  }

  #isChanged(automation) {
    return automation.deleted || !deepEqual(automation.config, automation.original);
  }

  #isDirty() {
    return !deepEqual(store.flows, store.savedFlows) || [...store.automations.values()].some((a) => this.#isChanged(a));
  }

  /** Run a change that can be undone, then draw everything again. */
  #change(action) {
    this.#pushUndo();
    action();
    this.#render();
  }

  #undo() {
    const last = store.undo.pop();
    if (!last) return;
    store.flows = last.flows;
    store.flowId = last.flowId;
    store.automations = new Map(last.automations);
    this.#selection = null;
    this.#render();
  }

  // ------------------------------------------------------------- placement

  #heightOf(node, place) {
    if (node.startsWith("entity:")) {
      if (!place?.open) return 90;
      const entityId = node.slice(7);
      const channels = inputChannels(entityId).length + outputChannels(entityId, this.#entity(entityId).attributes).length;
      return 90 + 26 * channels;
    }
    const automation = store.automations.get(node.slice(11));
    const ports = automation && this.#blueprintOf(automation)?.inputs?.filter(portKind).length;
    return 80 + 26 * (ports ?? 0);
  }

  /** The next free place at or below a point. */
  #freePlace(flow, node, x, y) {
    const height = this.#heightOf(node, flow.nodes[node]);
    const others = Object.entries(flow.nodes).filter(([name, place]) => name !== node && "x" in place);
    for (let tries = 0; tries < 200; tries++) {
      const hit = others.find(([name, place]) =>
        Math.abs(place.x - x) < NODE_WIDTH + 20 && y < place.y + this.#heightOf(name, place) + 14 && place.y < y + height + 14);
      if (!hit) break;
      y = hit[1].y + this.#heightOf(...hit) + 15;
    }
    return { x: Math.round(x), y: Math.round(y) };
  }

  /** Give a place to all entities that are wired, but not on the flow yet. */
  #placeMissing(flow) {
    for (const { uid, config } of this.#automationsOn(flow)) {
      const own = flow.nodes[`automation:${uid}`];
      for (const wire of wiresOf(uid, config, store.blueprints)) {
        const direct = parseDirect(config);
        for (const [side, port] of [["from", wire.from], ["to", wire.to]]) {
          if (flow.nodes[port.node]) continue;
          const anchor = direct ? flow.nodes[wire.from.node] ?? { x: own.ax ?? 40, y: own.ay ?? 40 } : own;
          const shift = side === "from" ? (direct ? 0 : -330) : 330;
          flow.nodes[port.node] = {
            ...this.#freePlace(flow, port.node, anchor.x + shift, anchor.y),
            ...(direct ? { open: true } : {}),
          };
        }
      }
      delete own.ax;
      delete own.ay;
    }
  }

  #addEntityNode(entityId, x, y) {
    const node = `entity:${entityId}`;
    if (this.#flow.nodes[node]) {
      this.#selection = { node };
      this.#render();
      this.#toast("Diese Entität ist schon auf dem Flow");
      return;
    }
    this.#change(() => {
      this.#flow.nodes[node] = this.#freePlace(this.#flow, node, x, y);
      this.#selection = { node };
    });
  }

  #addBlueprintNode(path, x, y) {
    this.#change(() => {
      const uid = newId();
      const node = `automation:${uid}`;
      store.automations.set(uid, {
        uid, entityId: null, original: null, editable: true, deleted: false, autoAlias: true,
        config: {
          alias: store.blueprints[path].name,
          description: "",
          use_blueprint: { path, input: {} },
        },
      });
      this.#flow.nodes[node] = this.#freePlace(this.#flow, node, x, y);
      this.#selection = { node };
    });
  }

  #addAutomation(uid, x, y) {
    this.#change(() => {
      const { config } = store.automations.get(uid);
      const node = `automation:${uid}`;
      const direct = kindOf(config, store.blueprints) === "direct";
      this.#flow.nodes[node] = direct ? { ax: x, ay: y } : this.#freePlace(this.#flow, node, x, y);
      this.#placeMissing(this.#flow);
      this.#selection = direct ? null : { node };
    });
  }

  // ----------------------------------------------------------------- wiring

  #connect(a, b) {
    const match = this.#match(a, b);
    if (match.reason) {
      if (match.expand) {
        for (const node of match.expand) this.#flow.nodes[node].open = true;
        this.#render();
      }
      this.#toast(match.reason);
      return;
    }
    const { from, to } = match;
    const blueprintPort = [from, to].find((port) => port.node.startsWith("automation:"));
    if (blueprintPort) {
      const automation = store.automations.get(blueprintPort.node.slice(11));
      if (!this.#checkEditable(automation)) return;
      const entityId = (blueprintPort === from ? to : from).node.slice(7);
      this.#change(() => {
        automation.config = addEntity(this.#inputOf(blueprintPort), automation.config, entityId);
        this.#updateAlias(automation);
      });
      return;
    }

    const source = from.node.slice(7);
    const channel = from.name.slice(3);
    const target = to.node.slice(7);
    const command = to.name.slice(3);
    const existing = this.#automationsOn(this.#flow).find((automation) => {
      const direct = automation.editable && parseDirect(automation.config);
      return direct && direct.entity === source && direct.channel === channel;
    });
    if (existing && parseDirect(existing.config).wires.some((w) => w.entity === target && w.channel === command)) {
      return;
    }
    this.#change(() => {
      if (existing) {
        existing.config = { ...existing.config, actions: [...existing.config.actions, directAction(target, command)] };
        this.#updateAlias(existing);
        return;
      }
      const uid = newId();
      const automation = {
        uid, entityId: null, original: null, editable: true, deleted: false, autoAlias: true,
        config: buildDirect(source, channel, [directAction(target, command)], ""),
      };
      store.automations.set(uid, automation);
      this.#flow.nodes[`automation:${uid}`] = {};
      this.#updateAlias(automation);
    });
  }

  #disconnect(wire) {
    const automation = store.automations.get(wire.uid);
    if (!this.#checkEditable(automation)) return;
    this.#change(() => {
      this.#removeWire(wire);
      this.#selection = null;
    });
  }

  #removeWire(wire) {
    const automation = store.automations.get(wire.uid);
    if (wire.input) {
      const input = this.#blueprintOf(automation).inputs.find(({ key }) => key === wire.input);
      automation.config = removeEntity(input, automation.config, wire.entity);
    } else {
      const actions = automation.config.actions.filter((_, index) => index !== wire.index);
      if (!actions.length) {
        this.#deleteAutomation(automation);
        return;
      }
      automation.config = { ...automation.config, actions };
    }
    this.#updateAlias(automation);
  }

  #deleteAutomation(automation) {
    if (automation.original) automation.deleted = true;
    else store.automations.delete(automation.uid);
    for (const flow of store.flows) delete flow.nodes[`automation:${automation.uid}`];
  }

  #removeNode(node) {
    if (node.startsWith("entity:")) {
      const wires = this.#wires().filter((wire) => wire.from.node === node || wire.to.node === node);
      if (wires.some((wire) => !store.automations.get(wire.uid).editable)) {
        this.#toast("Die Entität gehört zu einer Automatisierung, die nur in YAML geändert werden kann");
        return;
      }
      this.#change(() => {
        // From the last to the first, because removing one moves those after it
        for (const wire of wires.reverse()) this.#removeWire(wire);
        delete this.#flow.nodes[node];
        this.#selection = null;
      });
      return;
    }
    const automation = store.automations.get(node.slice(11));
    if (automation.original) {
      this.#toast("Rechts wählen: nur vom Flow nehmen oder die Automatisierung löschen");
      return;
    }
    this.#change(() => {
      this.#deleteAutomation(automation);
      this.#selection = null;
    });
  }

  #checkEditable(automation) {
    if (automation.editable) return true;
    this.#toast("Diese Automatisierung steht in einer eigenen YAML-Datei und lässt sich nur dort ändern");
    return false;
  }

  /** Name a new automation after its wires until someone enters a name. */
  #updateAlias(automation) {
    if (!automation.autoAlias) return;
    const direct = parseDirect(automation.config);
    let alias;
    if (direct) {
      const label = (channels, name) => channels.find((channel) => channel.name === name)?.label ?? name;
      const targets = direct.wires.map(
        (wire) => `${this.#entityName(wire.entity)} ${label(inputChannels(wire.entity), wire.channel)}`);
      const source = label(outputChannels(direct.entity, this.#entity(direct.entity).attributes), direct.channel);
      alias = `${this.#entityName(direct.entity)} ${source} → ${targets.join(", ")}`;
    } else {
      const blueprint = this.#blueprintOf(automation);
      const outputs = blueprint.inputs.filter((input) => input.output && input.required && portKind(input));
      const names = outputs.flatMap((input) => wiredEntities(input, automation.config)).map((id) => this.#entityName(id));
      alias = names.length ? `${names.join(", ")} – ${blueprint.name}` : blueprint.name;
    }
    automation.config = { ...automation.config, alias };
  }

  // ----------------------------------------------------------------- saving

  async #save() {
    if (this.#saving) return;
    const changed = [...store.automations.values()].filter((automation) => this.#isChanged(automation));
    const deleted = changed.filter((automation) => automation.deleted);
    if (deleted.length) {
      const names = deleted.map(({ original }) => `• ${original.alias ?? original.id}`).join("\n");
      if (!confirm(`Diese Automatisierungen werden endgültig gelöscht:\n${names}`)) return;
    }
    this.#saving = true;
    this.#renderHeader();
    const problems = [];
    let written = 0;
    for (const automation of changed) {
      const path = `config/automation/config/${encodeURIComponent(automation.uid)}`;
      automation.error = undefined;
      try {
        const blueprint = this.#blueprintOf(automation);
        const missing = !automation.deleted && blueprint?.inputs ? missingInputs(blueprint, automation.config) : [];
        if (missing.length) throw new Error(`Es fehlt: ${missing.map((input) => input.name).join(", ")}`);

        const current = await this.#hass.callApi("GET", path).catch((error) => {
          if (error.status_code === 404) return null;
          throw error;
        });
        if (automation.deleted && !current) {
          store.automations.delete(automation.uid);
          continue;
        }
        if (!deepEqual(current, automation.original)) {
          throw new Error("Wurde inzwischen an anderer Stelle geändert. „Neu laden“ holt den aktuellen Stand.");
        }
        if (automation.deleted) {
          await this.#hass.callApi("DELETE", path);
          store.automations.delete(automation.uid);
        } else {
          await this.#hass.callApi("POST", path, automation.config);
          // HA adds the id, everything else is stored as sent
          automation.config = { id: automation.uid, ...automation.config };
          automation.original = automation.config;
        }
        written++;
      } catch (error) {
        automation.error = errorText(error);
        problems.push(automation);
      }
    }

    // Flows only refer to automations that exist in HA
    const flows = clone(store.flows);
    for (const flow of flows) {
      for (const node of Object.keys(flow.nodes)) {
        const automation = node.startsWith("automation:") && store.automations.get(node.slice(11));
        if (automation && !automation.original) delete flow.nodes[node];
      }
    }
    let message = problems.length
      ? `${problems.length} nicht gespeichert: ${problems[0].config.alias}: ${problems[0].error}`
      : "Gespeichert";
    try {
      const { revision } = await this.#hass.callWS({ type: "node_editor/save_flows", revision: store.revision, flows });
      store.revision = revision;
      store.savedFlows = flows;
    } catch (error) {
      message = error.code === "outdated"
        ? "Die Anordnung wurde in einem anderen Fenster geändert und deshalb nicht gespeichert. Bitte neu laden."
        : `Die Anordnung wurde nicht gespeichert: ${errorText(error)}`;
    }
    store.undo = [];
    this.#saving = false;
    this.#render();
    this.#toast(message);
    if (written) setTimeout(() => this.#checkRunning(), 2000);
  }

  /** HA loads automations after answering, so look a little later whether it did. */
  async #checkRunning() {
    try {
      const { automations } = await this.#hass.callWS({ type: "node_editor/load" });
      let missing = 0;
      for (const { uid, entity_id } of automations) {
        const automation = store.automations.get(uid);
        if (!automation?.original) continue;
        automation.entityId = entity_id;
        if (!entity_id) missing++;
      }
      if (missing) {
        this.#toast("Gespeichert, aber von Home Assistant nicht geladen. In configuration.yaml muss „automation: !include automations.yaml“ stehen.");
      }
    } catch {
      // Only a check; the next load reports problems
    }
  }

  async #reload() {
    if (this.#isDirty() && !confirm("Nicht gespeicherte Änderungen verwerfen?")) return;
    try {
      await this.#load();
      this.#selection = null;
      this.#render();
    } catch (error) {
      this.#toast(`Laden fehlgeschlagen: ${errorText(error)}`);
    }
  }

  async #showYaml() {
    const automations = this.#automationsOn(this.#flow).map(({ uid, config }) => ({ id: uid, ...config }));
    try {
      const { yaml } = await this.#hass.callWS({ type: "node_editor/yaml", automations });
      const text = h("textarea", { value: yaml, readOnly: true, "aria-label": "YAML" });
      this.#dialog("YAML dieses Flows", [
        h("p", { class: "note" }, "Zum Beispiel für ein Package in Git. Dort eingetragene Automatisierungen danach hier löschen, sonst laufen sie doppelt."),
        text,
      ], h("button", { onclick: () => { text.select(); navigator.clipboard?.writeText(yaml); } }, "Kopieren"));
    } catch (error) {
      this.#toast(errorText(error));
    }
  }

  // -------------------------------------------------------------- frame

  #buildFrame() {
    this.menuButton = document.createElement("ha-menu-button");
    this.menuButton.hass = this.#hass;
    this.menuButton.narrow = this.isNarrow;
    this.header = h("div", { class: "actions" });
    this.tabs = h("nav", { "aria-label": "Flows" });
    this.items = h("div", { class: "items" });
    this.kinds = h("div", { class: "kinds" });
    this.palette = h("aside", { class: "palette closed" },
      this.kinds,
      h("div", { class: "search" }, h("input", {
        type: "search", placeholder: "Suchen", "aria-label": "Suchen",
        oninput: (event) => { this.#query = event.target.value; this.#renderPalette(); },
      })),
      this.items);
    this.lines = svg("svg");
    this.nodes = h("div");
    this.world = h("div", { class: "world" }, this.lines, this.nodes);
    this.hint = h("div", { class: "empty" });
    this.canvas = h("div", { class: "canvas", onpointerdown: (event) => this.#onCanvasDown(event) },
      this.world, this.hint,
      h("div", { class: "zoom", onpointerdown: (event) => event.stopPropagation() },
        h("button", { onclick: () => this.#zoomBy(1 / 1.25), "aria-label": "Verkleinern" }, "−"),
        h("button", { onclick: () => this.#zoomBy(1.25), "aria-label": "Vergrößern" }, "+"),
        h("button", { onclick: () => this.#fit() }, "Alles zeigen")));
    this.canvas.addEventListener("wheel", (event) => this.#onWheel(event), { passive: false });
    this.inspector = h("aside", { class: "inspector", hidden: true });
    this.main = h("main", {}, this.palette, this.canvas, this.inspector);
    this.shadowRoot.replaceChildren(
      h("style", {}, style),
      h("header", {}, this.menuButton, h("h1", {}, "Node-Editor"), h("span", { class: "spacer" }), this.header),
      this.tabs, this.main);
  }

  #render() {
    this.#renderHeader();
    this.#renderTabs();
    this.#renderPalette();
    const isNew = !store.views[store.flowId];
    this.#renderNodes();
    this.#renderInspector();
    if (isNew) this.#fit();
  }

  #renderHeader() {
    const dirty = store.loaded && this.#isDirty();
    this.header.replaceChildren(
      h("button", { class: "only-narrow", onclick: () => { this.palette.classList.toggle("closed"); } }, "Hinzufügen"),
      h("button", { onclick: () => this.#undo(), disabled: !store.undo.length }, "Rückgängig"),
      h("button", { onclick: () => this.#showYaml() }, "YAML"),
      h("button", { onclick: () => this.#reload() }, "Neu laden"),
      h("button", { class: "primary", onclick: () => this.#save(), disabled: !dirty || this.#saving },
        this.#saving ? "Speichert …" : "Speichern"));
  }

  #renderTabs() {
    this.tabs.replaceChildren(
      ...store.flows.map((flow) => h("button", {
        class: flow.id === store.flowId ? "active" : "",
        title: "Doppelklick: umbenennen",
        onclick: () => {
          if (flow.id === store.flowId) return;
          store.flowId = flow.id;
          this.#selection = null;
          this.#render();
        },
        ondblclick: () => this.#renameFlow(flow),
      }, flow.name)),
      h("button", {
        "aria-label": "Neuer Flow",
        onclick: () => {
          const name = prompt("Name des neuen Flows, zum Beispiel Keller")?.trim();
          if (!name) return;
          this.#change(() => {
            const flow = { id: newId(), name, nodes: {} };
            store.flows.push(flow);
            store.flowId = flow.id;
            this.#selection = null;
          });
        },
      }, "+"));
  }

  #renameFlow(flow) {
    const name = prompt("Name des Flows", flow.name)?.trim();
    if (name && name !== flow.name) this.#change(() => { flow.name = name; });
  }

  // ---------------------------------------------------------------- palette

  #renderPalette() {
    const kinds = { entities: "Entitäten", blueprints: "Blueprints", automations: "Vorhandene" };
    this.kinds.replaceChildren(...Object.entries(kinds).map(([kind, label]) => h("button", {
      class: kind === this.#paletteKind ? "active" : "",
      onclick: () => { this.#paletteKind = kind; this.#renderPalette(); },
    }, label)));

    const words = this.#query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = (...texts) => words.every((word) => texts.join(" ").toLowerCase().includes(word));
    let content;
    if (this.#paletteKind === "entities") content = this.#entityItems(found);
    else if (this.#paletteKind === "blueprints") content = this.#blueprintItems(found);
    else content = this.#automationItems(found);
    this.items.replaceChildren(...(content.length ? content : [h("div", { class: "note" }, "Nichts gefunden")]));
  }

  #areaOf(entityId) {
    const entry = this.#hass.entities?.[entityId];
    const areaId = entry?.area_id ?? this.#hass.devices?.[entry?.device_id]?.area_id;
    return this.#hass.areas?.[areaId]?.name;
  }

  #entityItems(found) {
    const groups = new Map();
    for (const entityId of Object.keys(this.#hass.states)) {
      const entry = this.#hass.entities?.[entityId];
      if (domainOf(entityId) === "automation" || entry?.hidden || entry?.entity_category) continue;
      const area = this.#areaOf(entityId);
      if (!found(this.#entityName(entityId), entityId, area ?? "")) continue;
      const group = area ?? "Ohne Bereich";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(entityId);
    }
    let left = 200;
    const result = [];
    for (const group of [...groups.keys()].sort((a, b) => (a === "Ohne Bereich") - (b === "Ohne Bereich") || a.localeCompare(b))) {
      const ids = groups.get(group).sort((a, b) => this.#entityName(a).localeCompare(this.#entityName(b))).slice(0, left);
      if (!ids.length) {
        result.push(h("div", { class: "note" }, "Es gibt weitere Treffer. Bitte genauer suchen."));
        break;
      }
      left -= ids.length;
      result.push(h("h3", {}, group), ...ids.map((id) =>
        this.#item(this.#entityName(id), id, (x, y) => this.#addEntityNode(id, x, y))));
    }
    return result;
  }

  #blueprintItems(found) {
    return Object.entries(store.blueprints)
      .filter(([path, blueprint]) => blueprint.inputs && found(blueprint.name, path))
      .sort(([, a], [, b]) => a.name.localeCompare(b.name))
      .map(([path, blueprint]) => this.#item(blueprint.name, path, (x, y) => this.#addBlueprintNode(path, x, y)));
  }

  #automationItems(found) {
    const shown = new Set(this.#automationsOn(this.#flow).map(({ uid }) => uid));
    const items = [...store.automations.values()]
      .filter(({ uid, config, deleted }) => !deleted && !shown.has(uid) && found(config.alias ?? uid))
      .sort((a, b) => (a.config.alias ?? a.uid).localeCompare(b.config.alias ?? b.uid))
      .map(({ uid, config }) => this.#item(
        config.alias ?? uid,
        { blueprint: "Blueprint", direct: "Direkte Verbindung", other: "Nur als Kasten" }[kindOf(config, store.blueprints)],
        (x, y) => this.#addAutomation(uid, x, y)));
    return items.length ? [h("div", { class: "note" }, "Automatisierungen, die nicht auf diesem Flow sind:"), ...items] : [];
  }

  /** An entry that is added by a click or by dragging it onto the canvas. */
  #item(title, subtitle, add) {
    let dragged = false;
    const item = h("button", {
      class: "item",
      onclick: () => {
        if (dragged) return;
        const box = this.canvas.getBoundingClientRect();
        const { x, y } = this.#toWorld(box.left + box.width / 2, box.top + box.height / 3);
        add(x - NODE_WIDTH / 2, y);
        this.palette.classList.add("closed");
      },
      onpointerdown: (down) => {
        dragged = false;
        if (down.button || down.pointerType === "touch") return;
        let ghost;
        this.#track(down, (move) => {
          if (!ghost && Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) < 6) return;
          if (!ghost) {
            dragged = true;
            ghost = h("div", { class: "item ghost" }, title);
            this.shadowRoot.append(ghost);
          }
          ghost.style.left = `${move.clientX - 20}px`;
          ghost.style.top = `${move.clientY - 15}px`;
        }, (up) => {
          ghost?.remove();
          const box = this.canvas.getBoundingClientRect();
          if (!ghost || up.type === "pointercancel" || up.clientX < box.left || up.clientX > box.right || up.clientY < box.top) return;
          const { x, y } = this.#toWorld(up.clientX - 20, up.clientY - 15);
          add(x, y);
        });
      },
    }, title, h("small", {}, subtitle));
    return item;
  }

  // ------------------------------------------------------------------ nodes

  #renderNodes() {
    this.#shownStates.clear();
    const flow = this.#flow;
    const wires = this.#wires();
    const used = new Set(wires.flatMap(({ from, to }) => [`${from.node}|out|${from.name}`, `${to.node}|in|${to.name}`]));
    const elements = [];
    for (const [node, place] of Object.entries(flow.nodes)) {
      let element;
      if (node.startsWith("entity:")) element = this.#entityNode(node, place, used);
      else {
        const automation = store.automations.get(node.slice(11));
        if (!automation || automation.deleted || kindOf(automation.config, store.blueprints) === "direct") continue;
        element = this.#automationNode(node, automation);
      }
      if (this.#selection?.node === node) element.classList.add("selected");
      element.style.left = `${place.x}px`;
      element.style.top = `${place.y}px`;
      element.addEventListener("pointerdown", (event) => this.#onNodeDown(event, node, element));
      elements.push(element);
    }
    this.nodes.replaceChildren(...elements);
    this.hint.hidden = elements.length > 0;
    this.hint.replaceChildren(h("div", {},
      "Entitäten und Blueprints aus der Liste hierher ziehen.", h("br"),
      "Dann von einem Anschluss zum anderen eine Linie ziehen."));
    this.#applyView();
    this.#renderWires(wires);
  }

  #port(node, side, name, label) {
    const port = { node, side, name };
    const element = h("div", {
      class: `port ${side}${name.startsWith("ch:") ? " channel" : ""}`,
      title: label,
      onpointerdown: (event) => this.#onPortDown(event, port, element),
    });
    element.port = port;
    return element;
  }

  #entityNode(node, place, used) {
    const entityId = node.slice(7);
    const { attributes } = this.#entity(entityId);
    const state = this.#hass.states[entityId];
    const rows = [
      ...inputChannels(entityId).map((channel) => ["in", channel]),
      ...outputChannels(entityId, attributes).map((channel) => ["out", channel]),
    ].filter(([side, { name }]) => place.open || used.has(`${node}|${side}|ch:${name}`));
    const icon = document.createElement("ha-state-icon");
    icon.hass = this.#hass;
    icon.stateObj = state;
    const sub = h("div", { class: "sub" });
    this.#shownStates.set(entityId, { state: null, icon, sub });
    this.#showState(entityId);
    return h("div", { class: `node entity${state ? "" : " faulty"}`, "data-node": node },
      h("div", { class: "head" },
        isControllable(entityId) || used.has(`${node}|in|entity`)
          ? this.#port(node, "in", "entity", "Eingang der Entität, für Ausgänge von Blueprints") : null,
        state ? icon : null,
        h("div", { class: "names" }, h("div", { class: "title" }, this.#entityName(entityId)), sub),
        this.#port(node, "out", "entity", "Ausgang der Entität, für Eingänge von Blueprints")),
      rows.length ? h("div", { class: "rows" }, rows.map(([side, { name, label }]) =>
        h("div", { class: `row ${side}` }, label, this.#port(node, side, `ch:${name}`, label)))) : null,
      h("button", {
        class: "more", "aria-expanded": String(Boolean(place.open)),
        onpointerdown: (event) => event.stopPropagation(),
        onclick: () => {
          if (place.open) delete place.open;
          else place.open = true;
          this.#render();
        },
      }, place.open ? "Kanäle zuklappen" : "Kanäle anzeigen"));
  }

  #automationNode(node, automation) {
    const { config } = automation;
    const blueprint = this.#blueprintOf(automation);
    const ports = blueprint?.inputs?.filter(portKind) ?? [];
    const missing = new Set(blueprint?.inputs ? missingInputs(blueprint, config).map(({ key }) => key) : []);
    const row = (input) => {
      const side = input.output ? "out" : "in";
      return h("div", { class: `row ${side}${missing.has(input.key) ? " missing" : ""}${input.required ? "" : " optional"}` },
        input.name, this.#port(node, side, `in:${input.key}`, input.description ?? input.name));
    };
    const classes = ["node", blueprint?.inputs ? "blueprint" : "other"];
    if (this.#isChanged(automation)) classes.push("changed");
    if (automation.error) classes.push("faulty");
    let sub = blueprint?.name ?? "Automatisierung";
    if (blueprint?.error || (config.use_blueprint && !blueprint)) sub = `Blueprint fehlt: ${config.use_blueprint.path}`;
    if (!automation.editable) sub = `Nur in YAML änderbar · ${sub}`;
    return h("div", { class: classes.join(" "), "data-node": node },
      h("div", { class: "head" }, h("div", { class: "names" },
        h("div", { class: "title" }, config.alias ?? automation.uid),
        h("div", { class: "sub", title: sub }, sub))),
      ports.length ? h("div", { class: "rows" },
        ports.filter((input) => !input.output).map(row), ports.filter((input) => input.output).map(row)) : null,
      automation.error ? h("div", { class: "problem" }, automation.error) : null);
  }

  #showState(entityId) {
    const shown = this.#shownStates.get(entityId);
    const state = this.#hass.states[entityId];
    if (shown.state === state && state) return;
    shown.state = state;
    if (!state) {
      shown.sub.textContent = `Nicht vorhanden: ${entityId}`;
      return;
    }
    const isEvent = ["event", "button", "input_button", "scene"].includes(domainOf(entityId));
    shown.sub.textContent = isEvent ? entityId : this.#hass.formatEntityState?.(state) ?? state.state;
    shown.sub.title = entityId;
    shown.icon.stateObj = state;
    shown.icon.classList.toggle("on", ["on", "open", "active", "playing", "home"].includes(state.state));
  }

  #updateStates() {
    for (const entityId of this.#shownStates.keys()) this.#showState(entityId);
  }

  // ------------------------------------------------------------------ wires

  #portElement({ node, side, name }) {
    return [...this.nodes.querySelectorAll(".port")].find(
      ({ port }) => port.node === node && port.side === side && port.name === name);
  }

  #centerOf(element) {
    const box = element.getBoundingClientRect();
    return this.#toWorld(box.left + box.width / 2, box.top + box.height / 2);
  }

  #curve(from, to) {
    const bend = Math.max(40, Math.min(160, Math.abs(to.x - from.x) / 2));
    return `M${from.x},${from.y} C${from.x + bend},${from.y} ${to.x - bend},${to.y} ${to.x},${to.y}`;
  }

  #renderWires(wires = this.#wires()) {
    const elements = [];
    for (const wire of wires) {
      const from = this.#portElement(wire.from);
      const to = this.#portElement(wire.to);
      if (!from || !to) continue;
      const curve = this.#curve(this.#centerOf(from), this.#centerOf(to));
      const group = svg("g", { class: `wire${this.#selection?.wire?.id === wire.id ? " selected" : ""}` },
        svg("path", { class: `line${wire.input ? "" : " direct"}`, d: curve }),
        svg("path", { class: "hit", d: curve }));
      group.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        this.#selection = { wire };
        this.#renderNodes();
        this.#renderInspector();
      });
      elements.push(group);
    }
    this.lines.replaceChildren(...elements);
  }

  // ------------------------------------------------------------------- view

  get #view() {
    return (store.views[store.flowId] ??= { x: 60, y: 40, scale: 1 });
  }

  #toWorld(clientX, clientY) {
    const box = this.canvas.getBoundingClientRect();
    const { x, y, scale } = this.#view;
    return { x: (clientX - box.left - x) / scale, y: (clientY - box.top - y) / scale };
  }

  #applyView() {
    const { x, y, scale } = this.#view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    this.canvas.style.backgroundSize = `${22 * scale}px ${22 * scale}px`;
    this.canvas.style.backgroundPosition = `${x}px ${y}px`;
  }

  #zoomAt(clientX, clientY, factor) {
    const view = this.#view;
    const box = this.canvas.getBoundingClientRect();
    const scale = Math.min(2, Math.max(0.25, view.scale * factor));
    const point = this.#toWorld(clientX, clientY);
    view.x = clientX - box.left - point.x * scale;
    view.y = clientY - box.top - point.y * scale;
    view.scale = scale;
    this.#applyView();
  }

  #zoomBy(factor) {
    const box = this.canvas.getBoundingClientRect();
    this.#zoomAt(box.left + box.width / 2, box.top + box.height / 2, factor);
  }

  #fit() {
    const elements = [...this.nodes.children];
    if (!elements.length) return;
    const left = Math.min(...elements.map((e) => e.offsetLeft));
    const top = Math.min(...elements.map((e) => e.offsetTop));
    const right = Math.max(...elements.map((e) => e.offsetLeft + e.offsetWidth));
    const bottom = Math.max(...elements.map((e) => e.offsetTop + e.offsetHeight));
    const { clientWidth, clientHeight } = this.canvas;
    const scale = Math.min(1, Math.max(0.25, Math.min((clientWidth - 80) / (right - left), (clientHeight - 80) / (bottom - top))));
    Object.assign(this.#view, {
      scale,
      x: (clientWidth - (right + left) * scale) / 2,
      y: (clientHeight - (bottom + top) * scale) / 2,
    });
    this.#applyView();
  }

  #onWheel(event) {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || !event.shiftKey && Math.abs(event.deltaY) >= 100 && !event.deltaX) {
      this.#zoomAt(event.clientX, event.clientY, Math.exp(-Math.max(-60, Math.min(60, event.deltaY)) / 200));
      return;
    }
    this.#view.x -= event.deltaX;
    this.#view.y -= event.deltaY;
    this.#applyView();
  }

  // ---------------------------------------------------------------- pointer

  /** Follow a pointer until it is released, even outside of the element. */
  #track(down, onMove, onEnd) {
    const mine = (handler) => (event) => { if (event.pointerId === down.pointerId) handler(event); };
    const move = mine(onMove);
    const end = mine((event) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      onEnd(event);
    });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  }

  #onCanvasDown(down) {
    if (down.button > 1) return;
    const start = { ...this.#view };
    let moved = false;
    this.canvas.classList.add("panning");
    this.#track(down, (move) => {
      moved ||= Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) > 4;
      this.#view.x = start.x + move.clientX - down.clientX;
      this.#view.y = start.y + move.clientY - down.clientY;
      this.#applyView();
    }, () => {
      this.canvas.classList.remove("panning");
      if (!moved && this.#selection) {
        this.#selection = null;
        this.#renderNodes();
        this.#renderInspector();
      }
    });
  }

  #onNodeDown(down, node, element) {
    down.stopPropagation();
    if (down.button) return;
    const place = this.#flow.nodes[node];
    const start = { ...place };
    const { scale } = this.#view;
    let moved = false;
    this.#track(down, (move) => {
      moved ||= Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) > 4;
      if (!moved) return;
      place.x = Math.round(start.x + (move.clientX - down.clientX) / scale);
      place.y = Math.round(start.y + (move.clientY - down.clientY) / scale);
      element.style.left = `${place.x}px`;
      element.style.top = `${place.y}px`;
      this.#renderWires();
    }, () => {
      this.#selection = { node };
      if (!moved) {
        this.#renderNodes();
        this.#renderInspector();
        return;
      }
      const { x, y } = place;
      Object.assign(place, { x: start.x, y: start.y });
      this.#change(() => Object.assign(place, { x, y }));
    });
  }

  #onPortDown(down, port, element) {
    down.stopPropagation();
    if (down.button) return;
    const from = this.#centerOf(element);
    const line = svg("path", { class: "draft" });
    this.lines.append(line);
    this.canvas.classList.add("wiring");
    element.classList.add("start");
    for (const other of this.nodes.querySelectorAll(".port")) {
      other.classList.toggle("fits", !this.#match(port, other.port).reason);
    }
    let moved = false;
    this.#track(down, (move) => {
      moved ||= Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) > 4;
      const to = this.#toWorld(move.clientX, move.clientY);
      line.setAttribute("d", port.side === "out" ? this.#curve(from, to) : this.#curve(to, from));
    }, (up) => {
      line.remove();
      this.canvas.classList.remove("wiring");
      element.classList.remove("start");
      for (const other of this.nodes.querySelectorAll(".port.fits")) other.classList.remove("fits");
      if (up.type === "pointercancel") return;
      const hit = this.shadowRoot.elementFromPoint(up.clientX, up.clientY);
      const target = moved && hit?.closest?.(".port");
      if (target) {
        this.#connect(port, target.port);
        return;
      }
      // Dropped next to a port, but on a node: take it if only one port fits
      const node = moved && hit?.closest?.(".node");
      if (node) {
        const fitting = [...node.querySelectorAll(".port")].filter((other) => !this.#match(port, other.port).reason);
        if (fitting.length === 1) this.#connect(port, fitting[0].port);
        else if (fitting.length) this.#toast("Mehrere Anschlüsse passen. Bitte direkt auf einen davon ziehen.");
        else this.#toast(this.#match(port, node.querySelector(".port")?.port ?? port).reason ?? "Hier passt kein Anschluss");
        return;
      }
      if (port.name.startsWith("in:")) this.#pickEntity(port, moved ? this.#toWorld(up.clientX, up.clientY) : null);
    });
  }

  /** Offer the entities that fit a port of a blueprint. */
  #pickEntity(port, point) {
    const automation = store.automations.get(port.node.slice(11));
    if (!this.#checkEditable(automation)) return;
    const input = this.#inputOf(port);
    const wired = wiredEntities(input, automation.config);
    const candidates = Object.keys(this.#hass.states)
      .filter((id) => !wired.includes(id) && fits(input, this.#entity(id)))
      .sort((a, b) => this.#entityName(a).localeCompare(this.#entityName(b)));
    const own = this.#flow.nodes[port.node];
    const list = h("div", { class: "items" });
    let dialog;
    const show = (query) => {
      const matching = candidates.filter((id) => `${this.#entityName(id)} ${id}`.toLowerCase().includes(query.toLowerCase()));
      list.replaceChildren(...matching.slice(0, 100).map((id) => h("button", {
        class: "item",
        onclick: () => {
          dialog.remove();
          this.#change(() => {
            const node = `entity:${id}`;
            const x = point ? point.x - (port.side === "in" ? NODE_WIDTH : 0) : own.x + (port.side === "in" ? -330 : 330);
            this.#flow.nodes[node] ??= this.#freePlace(this.#flow, node, x, point ? point.y - 23 : own.y);
            automation.config = addEntity(input, automation.config, id);
            this.#updateAlias(automation);
          });
        },
      }, this.#entityName(id), h("small", {}, id))));
      if (!matching.length) {
        list.append(h("div", { class: "note" }, "Keine passende Entität. Fehlende Helfer wie Timer oder Schalter unter „Einstellungen → Geräte & Dienste → Helfer“ anlegen."));
      }
    };
    show("");
    const search = h("input", { type: "search", placeholder: "Suchen", "aria-label": "Suchen", oninput: (event) => show(event.target.value) });
    dialog = this.#dialog(input.name, [input.description ? h("div", { class: "note" }, input.description) : null, search, list]);
    search.focus();
  }

  // -------------------------------------------------------------- inspector

  #renderInspector() {
    this.#selectors = [];
    let content = null;
    if (this.#selection?.wire) {
      // The wire may be a new object after a change
      const wire = this.#wires().find(({ id }) => id === this.#selection.wire.id);
      if (wire) content = this.#inspectWire(wire);
    } else if (this.#selection?.node && this.#flow.nodes[this.#selection.node]) {
      const { node } = this.#selection;
      content = node.startsWith("entity:") ? this.#inspectEntity(node) : this.#inspectAutomation(node);
    } else if (!Object.keys(this.#flow.nodes).length && store.flows.length > 1) {
      content = this.#inspectFlow();
    }
    this.inspector.hidden = !content;
    this.inspector.replaceChildren(...(content ?? []).filter(Boolean));
  }

  #inspectFlow() {
    return [
      h("h2", {}, this.#flow.name),
      h("p", {}, "Dieser Flow ist leer."),
      h("div", { class: "buttons" },
        h("button", { onclick: () => this.#renameFlow(this.#flow) }, "Umbenennen"),
        h("button", {
          class: "danger",
          onclick: () => this.#change(() => {
            store.flows = store.flows.filter((flow) => flow.id !== store.flowId);
            store.flowId = store.flows[0].id;
          }),
        }, "Flow löschen")),
    ];
  }

  #inspectEntity(node) {
    const entityId = node.slice(7);
    return [
      h("h2", {}, this.#entityName(entityId)),
      h("p", {}, entityId),
      this.#hass.states[entityId] ? null : h("p", {}, "Diese Entität gibt es in Home Assistant nicht (mehr). Vielleicht wurde sie umbenannt."),
      h("div", { class: "buttons" },
        this.#hass.states[entityId] && h("button", { onclick: () => this.dispatchEvent(new CustomEvent("hass-more-info", {
          bubbles: true, composed: true, detail: { entityId } })) }, "Details und Bedienung"),
        h("button", { class: "danger", onclick: () => this.#removeNode(node) }, "Mit allen Verbindungen entfernen")),
    ];
  }

  #inspectWire(wire) {
    const automation = store.automations.get(wire.uid);
    const name = ({ node }) => node.startsWith("entity:")
      ? this.#entityName(node.slice(7))
      : automation.config.alias ?? automation.uid;
    const content = [h("h2", {}, `${name(wire.from)} → ${name(wire.to)}`)];
    if (wire.input) {
      const input = this.#blueprintOf(automation).inputs.find(({ key }) => key === wire.input);
      content.push(h("p", {}, input.name));
    } else {
      const step = automation.config.actions[wire.index];
      content.push(
        this.#aliasField(automation),
        this.#selectorField(
          { name: "Zusätzliche Angaben", description: `Für ${step.action}, zum Beispiel brightness_pct: 50`, selector: { object: {} } },
          step.data,
          automation.editable,
          (value) => {
            const { data: _, ...rest } = step;
            const empty = !value || typeof value !== "object" || !Object.keys(value).length;
            const actions = automation.config.actions.map((old, index) => index !== wire.index ? old : empty ? rest : { ...rest, data: value });
            automation.config = { ...automation.config, actions };
          }));
    }
    content.push(h("div", { class: "buttons" },
      automation.original && !wire.input ? this.#openButton(automation) : null,
      h("button", { class: "danger", disabled: !automation.editable, onclick: () => this.#disconnect(wire) }, "Verbindung trennen")));
    return content;
  }

  #inspectAutomation(node) {
    const automation = store.automations.get(node.slice(11));
    if (!automation || automation.deleted) return null;
    const { config, editable } = automation;
    const blueprint = this.#blueprintOf(automation);
    const content = [this.#aliasField(automation)];
    if (blueprint?.description) content.push(h("p", {}, blueprint.description));
    if (automation.error) content.push(h("p", { class: "problem" }, automation.error));
    if (blueprint?.inputs) {
      for (const input of blueprint.inputs.filter((candidate) => !portKind(candidate))) {
        const value = input.key in inputsOf(config) ? inputsOf(config)[input.key] : input.default;
        content.push(this.#selectorField(input, value, editable, (changed) => {
          const reset = changed === undefined || (!input.required && deepEqual(changed, input.default));
          automation.config = withInput(automation.config, input.key, reset ? undefined : changed);
        }));
      }
    } else {
      content.push(h("p", {}, "Diese Automatisierung besteht aus eigenen Schritten. Der Editor zeigt sie nur an und ändert sie nicht."));
    }
    content.push(h("div", { class: "buttons" },
      automation.original ? this.#openButton(automation) : null,
      automation.original ? h("button", {
        onclick: () => this.#change(() => {
          delete this.#flow.nodes[node];
          this.#selection = null;
        }),
      }, "Nur vom Flow nehmen, läuft weiter") : null,
      h("button", {
        class: "danger", disabled: !editable,
        onclick: () => this.#change(() => {
          this.#deleteAutomation(automation);
          this.#selection = null;
        }),
      }, "Automatisierung löschen")));
    return content;
  }

  #openButton(automation) {
    return h("button", {
      onclick: () => {
        const path = automation.editable
          ? `/config/automation/edit/${encodeURIComponent(automation.uid)}`
          : `/config/automation/show/${automation.entityId}`;
        history.pushState(null, "", path);
        window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
      },
    }, "In Home Assistant öffnen");
  }

  #aliasField(automation) {
    return h("label", {}, "Name", h("input", {
      type: "text", value: automation.config.alias ?? "", disabled: !automation.editable,
      onchange: (event) => {
        const alias = event.target.value.trim();
        if (!alias) return;
        this.#change(() => {
          automation.config = { ...automation.config, alias };
          automation.autoAlias = false;
        });
      },
    }));
  }

  /** An input field of HA. It stays while typing, only the nodes are drawn again. */
  #selectorField(input, value, editable, apply) {
    const field = h("div", { class: "field" }, h("small", {}, "Lädt …"));
    loadSelectors().then((available) => {
      if (!available) {
        field.replaceChildren(input.name, h("small", {}, "Bitte in Home Assistant bearbeiten"));
        return;
      }
      const selector = document.createElement("ha-selector");
      Object.assign(selector, {
        hass: this.#hass, selector: input.selector, value, label: input.name, required: Boolean(input.required), disabled: !editable,
      });
      let undoable = true;
      selector.addEventListener("value-changed", (event) => {
        event.stopPropagation();
        const changed = event.detail.value;
        selector.value = changed;
        if (undoable) this.#pushUndo();
        undoable = false;
        apply(changed);
        this.#renderHeader();
        this.#renderNodes();
      });
      this.#selectors.push(selector);
      field.replaceChildren(selector, ...(input.description ? [h("small", {}, input.description)] : []));
    });
    return field;
  }

  #pushUndo() {
    store.undo.push({
      flows: clone(store.flows),
      flowId: store.flowId,
      automations: [...store.automations].map(([uid, automation]) => [uid, { ...automation }]),
    });
    if (store.undo.length > 50) store.undo.shift();
  }

  // ------------------------------------------------------- dialog and keys

  #dialog(title, content, ...buttons) {
    const modal = h("div", { class: "modal", onclick: (event) => { if (event.target === modal) modal.remove(); } },
      h("div", { class: "dialog", role: "dialog", ariaModal: "true", ariaLabel: title },
        h("h2", {}, title), content,
        h("footer", {}, buttons, h("button", { onclick: () => modal.remove() }, "Schließen"))));
    this.shadowRoot.append(modal);
    return modal;
  }

  #toast(message) {
    this.toast?.remove();
    clearTimeout(this.toastTimer);
    this.toast = h("div", { class: "toast", role: "status" }, message);
    this.main.append(this.toast);
    this.toastTimer = setTimeout(() => this.toast.remove(), 7000);
  }

  #onKey = (event) => {
    if (!store.loaded || !this.main) return;
    const modal = this.shadowRoot.querySelector(".modal");
    if (event.key === "Escape" && modal) {
      modal.remove();
      return;
    }
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (this.#isDirty()) this.#save();
      return;
    }
    const typing = event.composedPath().some((element) =>
      element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName));
    if (typing || modal) return;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault();
      this.#undo();
    } else if (event.key === "Delete" || event.key === "Backspace") {
      if (this.#selection?.wire) this.#disconnect(this.#selection.wire);
      else if (this.#selection?.node) this.#removeNode(this.#selection.node);
    }
  };

  #onUnload = (event) => {
    if (store.loaded && this.#isDirty()) event.preventDefault();
  };
}

customElements.define("node-editor-panel", NodeEditorPanel);
