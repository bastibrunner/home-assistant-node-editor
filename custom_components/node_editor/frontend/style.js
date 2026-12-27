export default `
:host { display: flex; flex-direction: column; height: 100vh; height: 100dvh; overflow: hidden;
  background: var(--primary-background-color); color: var(--primary-text-color);
  font-family: var(--ha-font-family-body, Roboto, sans-serif); font-size: 14px; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; border: 1px solid var(--divider-color); border-radius: 8px; background: var(--card-background-color); padding: 6px 12px; }
button:hover:not(:disabled) { border-color: var(--primary-color); }
button:disabled { opacity: .45; cursor: default; }
button:focus-visible, .item:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
button.primary { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
button.danger { color: var(--error-color); }
input[type=text], input[type=search] { width: 100%; padding: 8px 10px; border: 1px solid var(--divider-color); border-radius: 8px; background: var(--primary-background-color); }

header { display: flex; align-items: center; gap: 8px; min-height: 56px; padding: 0 12px; background: var(--app-header-background-color); color: var(--app-header-text-color); }
header h1 { font-size: 20px; font-weight: 400; margin: 0 auto 0 4px; white-space: nowrap; }
header .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 8px 0; }
header button { color: var(--primary-text-color); }
.filter { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--divider-color); background: var(--card-background-color); flex: none; }
.filter input { flex: 0 0 260px; }
.types { display: flex; gap: 6px; overflow-x: auto; flex: 1; scrollbar-width: thin; }
.types button { flex: none; border-radius: 16px; padding: 4px 12px; font-size: 13px; background: none; }
.types button.active { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
.types button.reset { border-color: transparent; text-decoration: underline; }
.status { color: var(--secondary-text-color); font-size: 13px; white-space: nowrap; }
main { flex: 1; display: flex; min-height: 0; position: relative; }

aside { width: 280px; flex: none; display: flex; flex-direction: column; min-height: 0; background: var(--card-background-color); }
aside.palette { border-right: 1px solid var(--divider-color); }
aside.inspector { width: 330px; border-left: 1px solid var(--divider-color); padding: 16px; overflow-y: auto; gap: 14px; }
.palette h2 { font-size: 16px; font-weight: 500; margin: 14px 12px 10px; }
.items { flex: 1; overflow-y: auto; padding: 0 8px 12px; }
.item { display: block; width: 100%; text-align: left; padding: 7px 10px; margin-bottom: 4px; border: 1px solid var(--divider-color); border-radius: 8px; background: var(--primary-background-color); cursor: grab; touch-action: pan-y; user-select: none; }
.item small { display: block; color: var(--secondary-text-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note { color: var(--secondary-text-color); padding: 8px 4px; line-height: 1.4; }
.ghost { position: fixed; z-index: 20; pointer-events: none; opacity: .85; width: 220px; }

.canvas { flex: 1; position: relative; overflow: hidden; min-width: 0; touch-action: none; cursor: grab;
  background-image: radial-gradient(var(--divider-color) 1px, transparent 1px); }
.canvas.far { background-image: none; }
.canvas.panning { cursor: grabbing; }
.world { position: absolute; left: 0; top: 0; width: 0; height: 0; transform-origin: 0 0; }
svg { position: absolute; left: 0; top: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
path { fill: none; }
path.line { stroke: var(--secondary-text-color); stroke-width: 2; }
path.line.shown-only { stroke-dasharray: 5 5; stroke-width: 1.5; opacity: .8; }
path.line.direct { stroke: var(--accent-color, #ff9800); }
path.hit { stroke: transparent; stroke-width: 16; pointer-events: stroke; cursor: pointer; }
g.wire:hover path.line { stroke-width: 3.5; }
g.wire.related path.line { stroke: var(--primary-color); stroke-width: 2.5; }
.faded g.wire:not(.related, .selected, :hover) { opacity: .4; }
g.wire.selected path.line { stroke: var(--primary-color); stroke-width: 3.5; }
path.draft { stroke: var(--primary-color); stroke-width: 2.5; stroke-dasharray: 6 5; }
.empty { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; padding: 24px; color: var(--secondary-text-color); pointer-events: none; line-height: 1.5; }
.zoom { position: absolute; right: 12px; bottom: 12px; display: flex; gap: 4px; }
.zoom button { min-width: 36px; padding: 6px; }

.node { position: absolute; width: 230px; background: var(--card-background-color); border: 1.5px solid var(--divider-color); border-radius: 10px; box-shadow: 0 1px 4px rgba(0,0,0,.18); cursor: move; user-select: none; touch-action: none; }
.node.open { z-index: 2; }
.area { position: absolute; font-size: 22px; font-weight: 500; color: var(--secondary-text-color); white-space: nowrap; }
.node.selected { border-color: var(--primary-color); box-shadow: 0 0 0 2px var(--primary-color); }
.node.blueprint > .head { background: color-mix(in srgb, var(--primary-color) 18%, transparent); }
.node.other > .head { background: var(--secondary-background-color); }
.node.changed > .head .title::after { content: " •"; color: var(--warning-color, #ff9800); }
.node.faulty { border-color: var(--error-color); }
.head { position: relative; display: flex; align-items: center; gap: 8px; min-height: 46px; padding: 6px 14px; border-radius: 8px 8px 0 0; }
.head .names { min-width: 0; flex: 1; }
.title { font-weight: 500; overflow-wrap: anywhere; line-height: 1.25; }
.sub { font-size: 12px; color: var(--secondary-text-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.head ha-state-icon { color: var(--state-icon-color, var(--secondary-text-color)); flex: none; }
.head ha-state-icon.on { color: var(--state-active-color, #ffc107); }
.rows { padding: 2px 0 8px; }
.row { position: relative; padding: 4px 16px; font-size: 13px; min-height: 26px; line-height: 18px; }
.row.out { text-align: right; }
.row.missing { color: var(--error-color); }
.row.optional { color: var(--secondary-text-color); }
.more { display: block; width: 100%; border: none; border-top: 1px solid var(--divider-color); border-radius: 0 0 9px 9px; background: none; font-size: 12px; padding: 4px; color: var(--secondary-text-color); }
.problem { font-size: 12px; color: var(--error-color); padding: 0 14px 8px; overflow-wrap: anywhere; }
.port { position: absolute; top: 50%; width: 28px; height: 28px; margin-top: -14px; cursor: crosshair; display: grid; place-items: center; touch-action: none; }
.port::before { content: ""; width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--card-background-color); background: var(--secondary-text-color); box-shadow: 0 0 0 1px var(--secondary-text-color); }
.port.channel::before { background: var(--accent-color, #ff9800); box-shadow: 0 0 0 1px var(--accent-color, #ff9800); border-radius: 3px; }
.port.in { left: -14px; } .port.out { right: -14px; }
.port:hover::before, .port.fits::before { background: var(--primary-color); box-shadow: 0 0 0 4px color-mix(in srgb, var(--primary-color) 35%, transparent); }
.wiring .port:not(.fits):not(.start) { opacity: .25; }

.inspector h2 { font-size: 18px; font-weight: 500; margin: 0; overflow-wrap: anywhere; }
.inspector p { margin: 0; line-height: 1.45; color: var(--secondary-text-color); }
.inspector label { display: block; font-weight: 500; }
.inspector label > * { margin-top: 4px; font-weight: 400; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field small { color: var(--secondary-text-color); line-height: 1.35; }
.buttons { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }

.modal { position: fixed; inset: 0; z-index: 30; display: grid; place-items: center; background: rgba(0,0,0,.45); padding: 16px; }
.dialog { display: flex; flex-direction: column; gap: 12px; width: min(560px, 100%); max-height: 85vh; background: var(--card-background-color); border-radius: 14px; padding: 20px; overflow: hidden; }
.dialog h2 { margin: 0; font-size: 18px; font-weight: 500; }
.dialog .items { padding: 0; }
.dialog .item { cursor: pointer; }
.dialog textarea { width: 100%; height: 50vh; font-family: ui-monospace, monospace; font-size: 12px; background: var(--primary-background-color); color: inherit; border: 1px solid var(--divider-color); border-radius: 8px; padding: 10px; }
.dialog footer { display: flex; justify-content: flex-end; gap: 8px; }
.toast { position: absolute; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 25; max-width: min(560px, 90%); padding: 10px 16px; border-radius: 8px; background: var(--primary-text-color); color: var(--primary-background-color); line-height: 1.4; }
.only-narrow { display: none; }

@media (max-width: 870px) {
  .only-narrow { display: inline-block; }
  .filter { flex-wrap: wrap; }
  .filter input { flex: 1 1 160px; }
  .types { order: 1; flex: 1 0 100%; }
  header h1 { display: none; }
  header .spacer { margin-left: auto; }
  aside.palette.closed { display: none; }
  aside.palette { position: absolute; z-index: 10; inset: 0 auto 0 0; box-shadow: 2px 0 8px rgba(0,0,0,.3); }
  aside.inspector { position: absolute; z-index: 10; left: 0; right: 0; bottom: 0; width: auto; max-height: 60%; border-top: 1px solid var(--divider-color); }
}
`;
