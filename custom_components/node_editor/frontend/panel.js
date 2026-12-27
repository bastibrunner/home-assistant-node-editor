import {
  addEntity, buildDirect, deepEqual, directAction, domainOf, fits, inputChannels, inputsOf, isControllable, domainLabel, kindOf,
  matchPorts, missingInputs, outputChannels, parseDirect, portKind, removeEntity, wiredEntities,
  wiresOf, withInput,
} from "./model.js";
import { pathOf, simpleRoute } from "./layers.js";
import { arrange, connectedNodes, freePlace, matchesText, NODE_WIDTH, visibleNodes } from "./layout.js";
import style from "./style.js";

const NO_AREA = "Ohne Bereich";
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
  loaded: false, places: {}, savedPlaces: {}, revision: 0, automations: new Map(), blueprints: {}, undo: [],
  open: new Set(), view: { x: 60, y: 40, scale: 1 }, layoutId: 0,
  filter: { query: "", types: new Set(), all: false },
};

class NodeEditorPanel extends HTMLElement {
  #hass;
  #selection = null; // {node} or {wire}
  #positions = new Map(); // where the nodes are shown, see #layout
  #labels = [];
  #routes = new Map(); // points of the wires, valid as long as both ends are there
  #isArranged = false;
  #heights = new Map();
  #kept = new Set(); // shown until the filter changes, even if they do not match any more
  #elements = new Map();
  #ports = new Map();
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
      this.#showFilterResult();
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
      data.automations.map(({ uid, entity_id, config, editable, reads, controls }) => [
        uid,
        { uid, entityId: entity_id, config, original: config, editable, reads, controls, deleted: false },
      ]),
    );
    store.blueprints = data.blueprints;
    store.places = data.places;
    store.savedPlaces = clone(data.places);
    store.revision = data.revision;
    store.undo = [];
    store.loaded = true;
    if (data.automations_error) this.#toast(`automations.yaml ist nicht lesbar: ${data.automations_error}`);
  }

  // ------------------------------------------------------------------- data

  #entity(entityId) {
    const state = this.#hass.states[entityId];
    return { entity_id: entityId, attributes: state?.attributes ?? {}, platform: this.#hass.entities?.[entityId]?.platform };
  }

  #entityName(entityId) {
    return this.#hass.states[entityId]?.attributes.friendly_name ?? entityId;
  }

  #areaOf(entityId) {
    const entry = this.#hass.entities?.[entityId];
    const areaId = entry?.area_id ?? this.#hass.devices?.[entry?.device_id]?.area_id;
    return this.#hass.areas?.[areaId]?.name ?? NO_AREA;
  }

  #automations() {
    return [...store.automations.values()].filter((automation) => !automation.deleted);
  }

  #wires() {
    return this.#automations().flatMap((automation) => wiresOf(automation, store.blueprints));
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
    return !deepEqual(store.places, store.savedPlaces) || [...store.automations.values()].some((a) => this.#isChanged(a));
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
    store.places = last.places;
    store.automations = new Map(last.automations);
    this.#selection = null;
    if (last.layoutId === store.layoutId) this.#positions = last.positions;
    else this.#layout();
    this.#render();
  }

  // ------------------------------------------------- filter and arrangement

  get #isFiltered() {
    return Boolean(store.filter.query.trim() || store.filter.types.size);
  }

  /** The entities that can be found: all but hidden ones and, unless wanted, settings of devices. */
  #listedEntities() {
    return Object.keys(this.#hass.states).filter((entityId) => {
      const entry = this.#hass.entities?.[entityId];
      return domainOf(entityId) !== "automation" && !entry?.hidden && (store.filter.all || !entry?.entity_category);
    });
  }

  #matches(entityId) {
    const { types, query } = store.filter;
    return (!types.size || types.has(domainOf(entityId))) &&
      matchesText(query, `${this.#entityName(entityId)} ${entityId} ${this.#areaOf(entityId)}`);
  }

  #visible(wires) {
    const wired = wires.flatMap(({ from, to }) => [from.node, to.node]).filter((node) => node.startsWith("entity:"));
    const entities = new Set([...this.#listedEntities().map((entityId) => `entity:${entityId}`), ...wired]);
    let nodes = entities;
    if (this.#isFiltered) {
      nodes = visibleNodes(new Set([...entities].filter((node) => this.#matches(node.slice(7)))), wires);
    }
    for (const node of this.#kept) if (!node.startsWith("entity:") || entities.has(node)) nodes.add(node);
    const result = new Set([...nodes].filter((node) => node.startsWith("entity:")));
    for (const { uid, config, original } of this.#automations()) {
      const node = `automation:${uid}`;
      const isShown = !this.#isFiltered || nodes.has(node) || !original;
      if (isShown && kindOf(config, store.blueprints) !== "direct") result.add(node);
    }
    return result;
  }

  #heightOf(node) {
    return this.#heights.get(node) ?? 180;
  }

  /** The height of a port in its node, measured once after drawing. */
  #portOf({ node, side, name }) {
    const port = this.#ports.get(`${node}|${side}|${name}`);
    if (!port) return 24;
    if (port.offset === undefined) {
      const own = this.#elements.get(node);
      let element = port.element;
      port.offset = own.clientTop + element.offsetHeight / 2;
      for (; element && element !== own; element = element.offsetParent) port.offset += element.offsetTop;
      port.offset = Math.round(port.offset);
    }
    return port.offset;
  }

  #arrange(nodes, wires, places) {
    const names = new Map([...nodes].map((node) => [node, node.startsWith("entity:")
      ? `${this.#entityName(node.slice(7))}` : store.automations.get(node.slice(11)).config.alias ?? ""]));
    const areas = new Map([...nodes].map((node) => [node, node.startsWith("entity:") ? this.#areaOf(node.slice(7)) : ""]));
    const { compare } = new Intl.Collator(undefined, { numeric: true });
    const sorted = [...nodes].sort((a, b) =>
      (areas.get(a) === NO_AREA) - (areas.get(b) === NO_AREA) || compare(areas.get(a), areas.get(b)) || compare(names.get(a), names.get(b)));
    return arrange(sorted, wires, {
      places,
      sizeOf: (node) => this.#heightOf(node),
      portOf: (port) => this.#portOf(port),
      groupOf: (node) => areas.get(node),
    });
  }

  /**
   * Arrange everything that is visible the next time it is drawn. With a
   * filter the nodes move together and places are neither used nor stored, so
   * the whole house stays as it is.
   */
  #layout() {
    store.layoutId++;
    this.#kept.clear();
    this.#isArranged = false;
  }

  /** Forget where nodes were moved to and arrange everything anew. */
  #arrangeAnew() {
    if (!this.#isFiltered && Object.keys(store.places).length) {
      this.#pushUndo();
      store.places = {};
    }
    this.#showFilterResult();
  }

  #showFilterResult() {
    this.#layout();
    this.#render();
    this.#showStart();
  }

  #move(node, place) {
    this.#positions.set(node, place);
    if (!this.#isFiltered) store.places[node] = place;
  }

  /**
   * These nodes and all that are connected with them stay where they are from
   * now on. Unless they were moved, connected nodes are arranged automatically.
   */
  #keepPlace(...nodes) {
    const connected = [...connectedNodes(nodes, this.#wires())];
    if (!connected.some((node) => store.places[node])) return;
    for (const node of connected) if (this.#positions.has(node)) this.#move(node, this.#positions.get(node));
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
      this.#positions.set(node, freePlace(this.#positions, (other) => this.#heightOf(other), node, x, y));
      this.#selection = { node };
    });
  }

  // ----------------------------------------------------------------- wiring

  #connect(a, b) {
    const match = this.#match(a, b);
    if (match.reason) {
      if (match.expand) {
        for (const node of match.expand) store.open.add(node.slice(7));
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
        this.#keepPlace(from.node, to.node);
      });
      return;
    }

    const source = from.node.slice(7);
    const channel = from.name.slice(3);
    const target = to.node.slice(7);
    const command = to.name.slice(3);
    const existing = this.#automations().find((automation) => {
      const direct = automation.editable && parseDirect(automation.config);
      return direct && direct.entity === source && direct.channel === channel;
    });
    if (existing && parseDirect(existing.config).wires.some((w) => w.entity === target && w.channel === command)) {
      return;
    }
    this.#change(() => {
      this.#keepPlace(from.node, to.node);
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
      this.#updateAlias(automation);
    });
  }

  #disconnect(wire) {
    const automation = store.automations.get(wire.uid);
    if (!this.#checkEditable(automation)) return;
    if (wire.shownOnly) {
      this.#toast("Diese Automatisierung hat eigene Schritte und lässt sich hier nicht ändern");
      return;
    }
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
    delete store.places[`automation:${automation.uid}`];
  }

  #removeNode(node) {
    if (node.startsWith("entity:")) {
      this.#toast("Entitäten bleiben stehen. Rechts lassen sich alle ihre Verbindungen trennen.");
      return;
    }
    const automation = store.automations.get(node.slice(11));
    if (!this.#checkEditable(automation)) return;
    this.#change(() => {
      this.#deleteAutomation(automation);
      this.#selection = null;
    });
  }

  #disconnectEntity(node) {
    const wires = this.#wires().filter((wire) => wire.from.node === node || wire.to.node === node);
    const own = wires.filter((wire) => !wire.shownOnly && store.automations.get(wire.uid).editable);
    if (own.length) {
      this.#change(() => {
        // From the last to the first, because removing one moves those after it
        for (const wire of own.reverse()) this.#removeWire(wire);
      });
    }
    if (own.length < wires.length) this.#toast("Automatisierungen mit eigenen Schritten oder aus anderen YAML-Dateien bleiben verbunden");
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

    // Places only refer to automations that exist in HA
    const places = Object.fromEntries(Object.entries(store.places).filter(([node]) =>
      node.startsWith("entity:") || store.automations.get(node.slice(11))?.original));
    let message = problems.length
      ? `${problems.length} nicht gespeichert: ${problems[0].config.alias}: ${problems[0].error}`
      : "Gespeichert";
    try {
      const { revision } = await this.#hass.callWS({ type: "node_editor/save_places", revision: store.revision, places });
      store.revision = revision;
      store.savedPlaces = places;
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
      this.#showFilterResult();
    } catch (error) {
      this.#toast(`Laden fehlgeschlagen: ${errorText(error)}`);
    }
  }

  async #showYaml() {
    const shown = new Set(this.#wires().filter(({ from, to }) => this.#kept.has(from.node) && this.#kept.has(to.node)).map(({ uid }) => uid));
    const automations = this.#automations()
      .filter(({ uid }) => shown.has(uid) || this.#kept.has(`automation:${uid}`))
      .map(({ uid, config }) => ({ id: uid, ...config }));
    try {
      const { yaml } = await this.#hass.callWS({ type: "node_editor/yaml", automations });
      const text = h("textarea", { value: yaml, readOnly: true, "aria-label": "YAML" });
      this.#dialog("YAML der angezeigten Automatisierungen", [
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
    let timer;
    this.types = h("div", { class: "types", role: "group", ariaLabel: "Typen" });
    this.status = h("span", { class: "status", role: "status" });
    this.search = h("input", {
      type: "search", value: store.filter.query, placeholder: "Entitäten filtern, z. B. Flur, Bad", "aria-label": "Entitäten filtern",
      oninput: () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          store.filter.query = this.search.value;
          this.#showFilterResult();
        }, 250);
      },
    });
    this.filter = h("div", { class: "filter" }, this.search, this.types, this.status);
    this.items = h("div", { class: "items" });
    this.palette = h("aside", { class: "palette closed" }, h("h2", {}, "Blueprints"), this.items);
    this.lines = svg("svg");
    this.nodes = h("div");
    this.titles = h("div");
    this.world = h("div", { class: "world" }, this.titles, this.lines, this.nodes);
    this.hint = h("div", { class: "empty" });
    this.canvas = h("div", { class: "canvas", onpointerdown: (event) => this.#onCanvasDown(event) },
      this.world, this.hint,
      h("div", { class: "zoom", onpointerdown: (event) => event.stopPropagation() },
        h("button", { onclick: () => this.#zoomBy(1 / 1.25), "aria-label": "Verkleinern" }, "−"),
        h("button", { onclick: () => this.#zoomBy(1.25), "aria-label": "Vergrößern" }, "+"),
        h("button", { onclick: () => this.#fit() }, "Alles zeigen"),
        h("button", { onclick: () => this.#arrangeAnew(), title: "Ordnet alles automatisch an, auch verschobene Nodes" }, "Neu anordnen")));
    this.canvas.addEventListener("wheel", (event) => this.#onWheel(event), { passive: false });
    this.inspector = h("aside", { class: "inspector", hidden: true });
    this.main = h("main", {}, this.palette, this.canvas, this.inspector);
    this.shadowRoot.replaceChildren(
      h("style", {}, style),
      h("header", {}, this.menuButton, h("h1", {}, "Node-Editor"), h("span", { class: "spacer" }), this.header),
      this.filter, this.main);
  }

  #render() {
    this.#renderHeader();
    this.#renderPalette();
    this.#renderNodes();
    this.#renderFilter();
    this.#renderInspector();
  }

  #renderHeader() {
    const dirty = store.loaded && this.#isDirty();
    this.header.replaceChildren(
      h("button", { class: "only-narrow", onclick: () => { this.palette.classList.toggle("closed"); } }, "Blueprints"),
      h("button", { onclick: () => this.#undo(), disabled: !store.undo.length }, "Rückgängig"),
      h("button", { onclick: () => this.#showYaml() }, "YAML"),
      h("button", { onclick: () => this.#reload() }, "Neu laden"),
      h("button", { class: "primary", onclick: () => this.#save(), disabled: !dirty || this.#saving },
        this.#saving ? "Speichert …" : "Speichern"));
  }

  #renderFilter() {
    const { filter } = store;
    const listed = this.#listedEntities();
    const types = new Set([...listed.map(domainOf), ...filter.types]);
    const { scrollLeft } = this.types;
    this.types.replaceChildren(
      ...(this.#isFiltered ? [h("button", {
        class: "reset",
        onclick: () => {
          filter.query = this.search.value = "";
          filter.types.clear();
          this.#showFilterResult();
        },
      }, "Filter aufheben")] : []),
      ...[...types].sort((a, b) => domainLabel(a).localeCompare(domainLabel(b))).map((type) => h("button", {
        class: filter.types.has(type) ? "active" : "", "aria-pressed": String(filter.types.has(type)), title: type,
        onclick: () => {
          if (!filter.types.delete(type)) filter.types.add(type);
          this.#showFilterResult();
        },
      }, domainLabel(type))),
      h("button", {
        class: filter.all ? "active" : "", "aria-pressed": String(filter.all),
        title: "Zeigt auch Entitäten, die Geräte einstellen oder ihren Zustand melden",
        onclick: () => {
          filter.all = !filter.all;
          this.#showFilterResult();
        },
      }, "+ Diagnose"));
    this.types.scrollLeft = scrollLeft;
    const entities = [...this.#kept].filter((node) => node.startsWith("entity:")).length;
    this.status.textContent = `${entities} Entitäten`;
  }

  // ---------------------------------------------------------------- palette

  #renderPalette() {
    const items = Object.entries(store.blueprints)
      .filter(([, blueprint]) => blueprint.inputs)
      .sort(([, a], [, b]) => a.name.localeCompare(b.name))
      .map(([path, blueprint]) => this.#item(blueprint.name, path, (x, y) => this.#addBlueprintNode(path, x, y)));
    this.items.replaceChildren(...(items.length ? items : [h("div", { class: "note" },
      "Es gibt noch keine. Unter „Einstellungen → Automatisierungen & Szenen → Blueprints“ lassen sich welche importieren.")]));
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
    const wires = this.#wires();
    const visible = this.#visible(wires);
    this.#kept = visible;
    const { node: selected, wire: selectedWire } = this.#selection ?? {};
    if ((selected && !visible.has(selected)) || (selectedWire && !visible.has(selectedWire.from.node))) this.#selection = null;
    const used = new Set(wires.flatMap(({ from, to }) => [`${from.node}|out|${from.name}`, `${to.node}|in|${to.name}`]));
    this.#shownStates.clear();
    this.#elements.clear();
    this.#ports.clear();
    for (const node of visible) {
      const element = node.startsWith("entity:")
        ? this.#entityNode(node, used)
        : this.#automationNode(node, store.automations.get(node.slice(11)));
      element.addEventListener("pointerdown", (event) => this.#onNodeDown(event, node, element));
      this.#elements.set(node, element);
    }
    this.nodes.replaceChildren(...this.#elements.values());
    this.#heights = new Map([...this.#elements].map(([node, element]) => [node, element.offsetHeight]));
    this.#placeNodes(visible, wires);
    for (const [node, element] of this.#elements) {
      const { x, y } = this.#positions.get(node);
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
    }
    this.titles.replaceChildren(...this.#labels.map(({ text, x, y }) => {
      const title = h("div", { class: "area" }, text);
      title.style.left = `${x}px`;
      title.style.top = `${y}px`;
      return title;
    }));
    this.hint.hidden = visible.size > 0;
    this.hint.textContent = "Keine Entität passt zu diesem Filter";
    this.#applyView();
    this.#markSelection(wires);
  }

  #placeNodes(visible, wires) {
    if (!this.#isArranged) {
      const { positions, labels, routes } = this.#arrange(visible, wires, this.#isFiltered ? {} : store.places);
      this.#positions = positions;
      this.#labels = labels;
      this.#routes = routes;
      this.#isArranged = true;
    } else if ([...visible].some((node) => !this.#positions.has(node))) {
      this.#positions = this.#arrange(visible, wires, Object.fromEntries(this.#positions)).positions;
    }
  }

  #markSelection(wires) {
    for (const [node, element] of this.#elements) element.classList.toggle("selected", this.#selection?.node === node);
    this.#renderWires(wires);
  }

  #select(selection) {
    this.#selection = selection;
    this.#markSelection();
    this.#renderInspector();
  }

  #port(node, side, name, label) {
    const port = { node, side, name };
    const element = h("div", {
      class: `port ${side}${name.startsWith("ch:") ? " channel" : ""}`,
      title: label,
      onpointerdown: (event) => this.#onPortDown(event, port, element),
    });
    element.port = port;
    this.#ports.set(`${node}|${side}|${name}`, { element });
    return element;
  }

  #entityNode(node, used) {
    const entityId = node.slice(7);
    const { attributes } = this.#entity(entityId);
    const isOpen = store.open.has(entityId);
    const state = this.#hass.states[entityId];
    const rows = [
      ...inputChannels(entityId).map((channel) => ["in", channel]),
      ...outputChannels(entityId, attributes).map((channel) => ["out", channel]),
    ].filter(([side, { name }]) => isOpen || used.has(`${node}|${side}|ch:${name}`));
    const icon = document.createElement("ha-state-icon");
    icon.hass = this.#hass;
    icon.stateObj = state;
    const sub = h("div", { class: "sub" });
    this.#shownStates.set(entityId, { state: null, icon, sub });
    this.#showState(entityId);
    return h("div", { class: `node entity${state ? "" : " faulty"}${isOpen ? " open" : ""}`, "data-node": node },
      h("div", { class: "head" },
        isControllable(entityId) || used.has(`${node}|in|entity`)
          ? this.#port(node, "in", "entity", "Eingang der Entität, für Ausgänge von Blueprints") : null,
        state ? icon : null,
        h("div", { class: "names" }, h("div", { class: "title" }, this.#entityName(entityId)), sub),
        this.#port(node, "out", "entity", "Ausgang der Entität, für Eingänge von Blueprints")),
      rows.length ? h("div", { class: "rows" }, rows.map(([side, { name, label }]) =>
        h("div", { class: `row ${side}` }, label, this.#port(node, side, `ch:${name}`, label)))) : null,
      h("button", {
        class: "more", "aria-expanded": String(isOpen),
        onpointerdown: (event) => event.stopPropagation(),
        onclick: () => {
          if (!store.open.delete(entityId)) store.open.add(entityId);
          if (this.#isFiltered) this.#isArranged = false;
          this.#renderNodes();
        },
      }, isOpen ? "Kanäle zuklappen" : "Kanäle anzeigen"));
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
    const rows = blueprint?.inputs
      ? [...ports.filter((input) => !input.output), ...ports.filter((input) => input.output)].map(row)
      : [["in", "reads", "Verwendet"], ["out", "controls", "Steuert"]].map(([side, name, label]) =>
        h("div", { class: `row ${side} optional` }, label, this.#port(node, side, name, label)));
    const classes = ["node", blueprint?.inputs ? "blueprint" : "other"];
    if (this.#isChanged(automation)) classes.push("changed");
    if (automation.error) classes.push("faulty");
    let sub = blueprint?.name ?? "Automatisierung mit eigenen Schritten";
    if (blueprint?.error || (config.use_blueprint && !blueprint)) sub = `Blueprint fehlt: ${config.use_blueprint.path}`;
    if (!automation.editable) sub = `Nur in YAML änderbar · ${sub}`;
    return h("div", { class: classes.join(" "), "data-node": node },
      h("div", { class: "head" }, h("div", { class: "names" },
        h("div", { class: "title" }, config.alias ?? automation.uid),
        h("div", { class: "sub", title: sub }, sub))),
      rows.length ? h("div", { class: "rows" }, rows) : null,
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

  /** Where a port is, or null if it is not shown. */
  #portPlace(port) {
    const place = this.#positions.get(port.node);
    if (!place || !this.#ports.has(`${port.node}|${port.side}|${port.name}`)) return null;
    return { x: place.x + (port.side === "out" ? NODE_WIDTH : 0), y: place.y + this.#portOf(port) };
  }

  #centerOf(element) {
    const box = element.getBoundingClientRect();
    return this.#toWorld(box.left + box.width / 2, box.top + box.height / 2);
  }

  #boxes() {
    return [...this.#heights].map(([node, height]) => ({ ...this.#positions.get(node), height }));
  }

  #pathOfWire({ id }, from, to) {
    const route = this.#routes.get(id);
    const isAt = (point, port) => Math.abs(point.x - port.x) < 2 && Math.abs(point.y - port.y) < 2;
    return pathOf(route && isAt(route[0], from) && isAt(route[route.length - 1], to) ? route : simpleRoute(from, to, this.#boxes()));
  }

  #renderWires(wires = this.#wires()) {
    const { node, wire: selected } = this.#selection ?? {};
    const elements = [];
    const highlighted = [];
    for (const wire of wires) {
      const from = this.#portPlace(wire.from);
      const to = this.#portPlace(wire.to);
      if (!from || !to) continue;
      const path = this.#pathOfWire(wire, from, to);
      const isRelated = node && (wire.from.node === node || wire.to.node === node);
      const state = selected?.id === wire.id ? " selected" : isRelated ? " related" : "";
      const group = svg("g", { class: `wire${state}` },
        svg("path", { class: `line${wire.shownOnly ? " shown-only" : wire.input ? "" : " direct"}`, d: path }),
        svg("path", { class: "hit", d: path }));
      group.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        this.#select({ wire });
      });
      (state ? highlighted : elements).push(group);
    }
    this.lines.classList.toggle("faded", highlighted.length > 0);
    this.lines.replaceChildren(...elements, ...highlighted);
  }

  // ------------------------------------------------------------------- view

  get #view() {
    return store.view;
  }

  #toWorld(clientX, clientY) {
    const box = this.canvas.getBoundingClientRect();
    const { x, y, scale } = this.#view;
    return { x: (clientX - box.left - x) / scale, y: (clientY - box.top - y) / scale };
  }

  #applyView() {
    const { x, y, scale } = this.#view;
    this.world.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    this.canvas.classList.toggle("far", scale < 0.4);
    this.canvas.style.backgroundSize = `${22 * scale}px ${22 * scale}px`;
    this.canvas.style.backgroundPosition = `${x}px ${y}px`;
  }

  #zoomAt(clientX, clientY, factor) {
    const view = this.#view;
    const box = this.canvas.getBoundingClientRect();
    const scale = Math.min(2, Math.max(0.05, view.scale * factor));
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

  #bounds() {
    const boxes = [...this.#elements].map(([node, element]) => ({ ...this.#positions.get(node), height: element.offsetHeight }));
    if (!boxes.length) return null;
    return {
      left: Math.min(...boxes.map(({ x }) => x)),
      top: Math.min(...boxes.map(({ y }) => y)) - 40,
      right: Math.max(...boxes.map(({ x }) => x + NODE_WIDTH)),
      bottom: Math.max(...boxes.map(({ y, height }) => y + height)),
    };
  }

  #fit(smallest = 0.05) {
    const bounds = this.#bounds();
    if (!bounds) return;
    const { left, top, right, bottom } = bounds;
    const { clientWidth, clientHeight } = this.canvas;
    const wanted = Math.min(1, (clientWidth - 80) / (right - left), (clientHeight - 80) / (bottom - top));
    const scale = Math.max(smallest, wanted);
    // What does not fit is shown from its beginning
    const start = (from, to, size) => (to - from) * scale > size - 60 ? 40 - from * scale : (size - (to + from) * scale) / 2;
    Object.assign(this.#view, { scale, x: start(left, right, clientWidth), y: start(top, bottom, clientHeight) });
    this.#applyView();
  }

  /** Show everything if it stays readable, else the selected node or the beginning. */
  #showStart() {
    this.#fit(0.6);
    const place = this.#positions.get(this.#selection?.node);
    if (!place) return;
    const { clientWidth, clientHeight } = this.canvas;
    const { x, y, scale } = this.#view;
    const [left, top] = [x + place.x * scale, y + place.y * scale];
    if (left > 0 && top > 0 && left + NODE_WIDTH * scale < clientWidth && top + 200 * scale < clientHeight) return;
    this.#view.x = clientWidth / 2 - (place.x + NODE_WIDTH / 2) * scale;
    this.#view.y = clientHeight / 2 - (place.y + 80) * scale;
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
      if (!moved && this.#selection) this.#select(null);
    });
  }

  #onNodeDown(down, node, element) {
    down.stopPropagation();
    if (down.button) return;
    const start = this.#positions.get(node);
    const { scale } = this.#view;
    const wires = this.#wires();
    let moved = false;
    this.#track(down, (move) => {
      moved ||= Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) > 4;
      if (!moved) return;
      const place = {
        x: Math.round(start.x + (move.clientX - down.clientX) / scale),
        y: Math.round(start.y + (move.clientY - down.clientY) / scale),
      };
      this.#positions.set(node, place);
      element.style.left = `${place.x}px`;
      element.style.top = `${place.y}px`;
      this.#renderWires(wires);
    }, () => {
      if (moved && !this.#isFiltered) {
        const place = this.#positions.get(node);
        this.#positions.set(node, start);
        this.#pushUndo();
        this.#move(node, place);
        this.#keepPlace(node);
        this.#renderHeader();
      } else if (moved) {
        this.#toast("Mit Filter ordnet sich die Ansicht selbst an. Dauerhaft verschieben lassen sich Nodes nur ohne Filter.");
      }
      this.#select({ node });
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
      line.setAttribute("d", pathOf(port.side === "out" ? simpleRoute(from, to) : simpleRoute(to, from)));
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
    const own = this.#positions.get(port.node);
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
            // An entity that belongs to another flow stays there
            const isLoose = !this.#wires().some(({ from, to }) => from.node === node || to.node === node);
            if (isLoose || !this.#positions.has(node)) {
              this.#positions.set(node, freePlace(this.#positions, (other) => this.#heightOf(other), node, x, point ? point.y - 23 : own.y));
            }
            this.#keepPlace(port.node, node);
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
    } else if (this.#selection?.node && this.#kept.has(this.#selection.node)) {
      const { node } = this.#selection;
      content = node.startsWith("entity:") ? this.#inspectEntity(node) : this.#inspectAutomation(node);
    }
    this.inspector.hidden = !content;
    this.inspector.replaceChildren(...(content ?? []).filter(Boolean));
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
        h("button", { class: "danger", onclick: () => this.#disconnectEntity(node) }, "Alle Verbindungen trennen")),
    ];
  }

  #inspectWire(wire) {
    const automation = store.automations.get(wire.uid);
    const name = ({ node }) => node.startsWith("entity:")
      ? this.#entityName(node.slice(7))
      : automation.config.alias ?? automation.uid;
    const content = [h("h2", {}, `${name(wire.from)} → ${name(wire.to)}`)];
    if (wire.shownOnly) {
      content.push(h("p", {}, "Diese Automatisierung hat eigene Schritte. Die Linie zeigt nur, dass sie die Entität benutzt."),
        h("div", { class: "buttons" }, this.#openButton(automation)));
      return content;
    }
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
      h("button", {
        class: "danger", disabled: !editable,
        onclick: () => this.#removeNode(node),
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
      places: { ...store.places },
      automations: [...store.automations].map(([uid, automation]) => [uid, { ...automation }]),
      positions: new Map(this.#positions),
      layoutId: store.layoutId,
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
