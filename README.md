# Node-Editor für Home Assistant

Verbindet Entitäten und Blueprints grafisch, ähnlich wie in Node-RED. Entitäten und Blueprints sind Nodes, Linien verbinden ihre Anschlüsse. Das Ergebnis sind normale Automatisierungen von Home Assistant. Sie laufen auch weiter, wenn der Editor entfernt wird.

```
Taster Flur ──► Taster schaltet und dimmt Licht ──► Licht Flur
 (Entität)               (Blueprint)                 (Entität)
```

## Installation

Voraussetzungen: Home Assistant 2026.10 oder neuer, und in `configuration.yaml` steht wie üblich `automation: !include automations.yaml`.

1. Den Ordner `custom_components/node_editor` nach `config/custom_components/` kopieren und Home Assistant neu starten.
2. Unter „Einstellungen → Geräte & Dienste → Integration hinzufügen“ „Node-Editor“ auswählen.

Danach steht der Editor in der Seitenleiste, nur für Administratoren.

## Bedienung

Eine Fläche zeigt alle Entitäten und alle vorhandenen Automatisierungen mit ihren Verbindungen. Ein Flow ist ein Blueprint mit allen Entitäten, die mit ihm verbunden sind. Entitäten ohne Verbindung stehen darunter, nach Bereichen geordnet.

- **Filtern:** oben nach Name, Entitäts-ID oder Bereich suchen und nach Typ auswählen. Passt eine Entität, erscheint ihr ganzer Flow. Mehrere Wörter müssen alle vorkommen, ein Komma trennt Alternativen: `licht flur, bad`. Sind Name und Typ angegeben, muss beides passen.
- **Hinzufügen:** links einen Blueprint anklicken oder auf die Fläche ziehen.
- **Verbinden:** eine Linie von einem Anschluss zum anderen ziehen. Passende Anschlüsse leuchten auf. Ein Klick auf den Anschluss eines Blueprints zeigt alle passenden Entitäten.
- **Einstellen:** Einen Blueprint anklicken, um Werte wie Dauer oder Helligkeit rechts einzutragen.
- **Trennen und löschen:** Linie anklicken und die Entf-Taste drücken trennt sie. Bei einem Blueprint löscht das die Automatisierung, nach einer Rückfrage beim Speichern. Entitäten bleiben immer stehen.
- **Anordnen:** Der Editor ordnet alles selbst an, von links nach rechts wie das Signal läuft. Verschobene Nodes behalten mit allem, was verbunden ist, ihren Platz. „Neu anordnen“ hebt das wieder auf. Mit Filter rücken die Treffer zusammen, Verschieben gilt dann nur vorübergehend.
- **Verfolgen:** Eine Node anklicken hebt ihre Linien hervor. Linien vom selben Anschluss laufen gemeinsam und verzweigen sich an den runden Ecken. Wo sich Linien gerade kreuzen, sind sie nicht verbunden.
- **Speichern:** Erst dann ändert sich etwas in Home Assistant. Unvollständige Blueprints werden nicht gespeichert und zeigen, was fehlt.

Versteckte Entitäten fehlen. Entitäten, die Geräte einstellen oder ihren Zustand melden, zeigt „+ Diagnose“.

### Zwei Arten von Verbindungen

| Anschluss | Bedeutung |
| --- | --- |
| Rund, grau | Die ganze Entität. Verbindet sie mit einem Blueprint, der selbst entscheidet, was er mit ihr macht. |
| Eckig, orange | Ein Kanal, zum Beispiel „Doppelt gedrückt“ oder „Einschalten“. Verbindet zwei Entitäten direkt, ohne Blueprint. Dazu „Kanäle anzeigen“ anklicken. |

Alle Linien, die vom selben Kanal ausgehen, bilden zusammen eine Automatisierung. Zusätzliche Angaben wie `brightness_pct: 50` stehen rechts, wenn die Linie ausgewählt ist.

### Ein- und Ausgänge von Blueprints

Blueprints kennen in Home Assistant nur Eingaben. Der Editor zeigt eine Eingabe rechts als Ausgang, wenn eine Aktion des Blueprints auf sie zielt, zum Beispiel das Licht, das geschaltet wird. Auch Timer und Merker sind deshalb Ausgänge.

## Grenzen

- **Eigene Schritte:** Automatisierungen mit Bedingungen, Verzögerungen oder Verzweigungen erscheinen als Kasten. Gestrichelte Linien zeigen, welche Entitäten sie verwenden und steuern. Entitäten, die nur in Templates vorkommen, können fehlen, ebenso `entity_id: all`. Der Editor ändert diese Automatisierungen nicht.
- **Andere YAML-Dateien:** Automatisierungen aus Packages werden angezeigt, lassen sich aber nur dort ändern. Umgekehrt gibt „YAML“ die gerade angezeigten Automatisierungen so aus, dass sie in ein Package passen.
- **Blueprints** nur für Automatisierungen, nicht für Skripte. Eingaben für Geräte und Bereiche stehen rechts in den Einstellungen und sind keine Anschlüsse.
- **Änderungen an anderer Stelle:** Wurde eine Automatisierung inzwischen woanders geändert, überschreibt der Editor sie nicht, sondern bittet darum, neu zu laden.

## Entwicklung

Die Oberfläche in `custom_components/node_editor/frontend` ist einfaches JavaScript und muss nicht gebaut werden: `model.js` enthält die Logik, `layout.js` Filter und Anordnung der Gruppen, `layers.js` das Schichten-Layout einer Gruppe, `panel.js` die Darstellung. Nach einer Änderung die Seite neu laden.

```bash
uv venv --python 3.14
uv pip install pytest-homeassistant-custom-component ruff
uv pip install -c .venv/lib/python3.14/site-packages/homeassistant/package_constraints.txt habluetooth bluetooth-adapters
.venv/bin/python -m pytest
node --test tests/*.test.mjs
```

Die Python-Tests brauchen Node.js: Sie lassen die Automatisierungen, die `model.js` erzeugt, in Home Assistant laufen. `tests/blueprints` sind Kopien aus [home-assistant-wago750](https://github.com/bastibrunner/home-assistant-wago750).

## Lizenz

[MIT](LICENSE)
