# magpie-agent-backglance

[简体中文](README.md) | **English**

Unofficial community plugin that connects **Backglance** (formerly Hindsight) to Magpie's Agents page. Pick models in Magpie; the plugin writes them into the current Backglance account's SQLite settings, keeps them in sync, and restores your original AI settings on disconnect.

> Backglance was renamed from Hindsight in `0.13.3`. Its data folder and database file names did not change, so existing data carries over as is.

## Requirements

- Magpie `0.1.5169+`
- **Backglance `0.12.0+`** (`0.11.x` fails with an upgrade message instead of writing broken settings)
- Selected models must speak the OpenAI-compatible chat API; chat also needs `tools`

Uses Magpie's bundled Bun runtime; no npm runtime dependencies.

## Install

```text
magpie plugin add github:LuM1G/magpie-agent-backglance
```

Open **Agents → Backglance**, tick models, and connect. Restart Magpie once after updating the plugin. An existing connection needs no re-ticking.

## What it takes over

The plugin manages Backglance's three AI tasks: **daily report, weekly report, chat**.

| Task | Written value |
| --- | --- |
| Daily / Chat | points at the active Magpie connection |
| Weekly | `inherit` (follows the daily report) |
| OCR, embeddings, local vision | untouched |

No separate chat/summary switch: connecting takes over all three, so all three consume tokens.

## Routing groups

Besides single models, the Agents page lists Magpie **routing groups** (e.g. `auto/deepseek-v4.1-flash`). Ticking one routes Backglance through Magpie's failover instead of pinning a single model.

## Changed the config but the app still shows the old one?

**That is expected, not a broken plugin.** The plugin writes Backglance's database, and Backglance reads its settings once at startup and does not redraw the page afterwards. So:

- the database already holds the new config (the plugin did its job)
- the page still shows the old one (Backglance has not re-read it)

**Quit Backglance completely and reopen it** to see the new config. That means ending the process (tray icon → Quit, or ending `hindsight.exe` in Task Manager), not just closing the window.

## Connections and the limit

Backglance stores at most ten cloud connections. Plugin-created ones use a `magpie:` id and display as `Magpie · <model>`.

- The limit includes your existing connections; the plugin never deletes yours.
- When slots run out it fills what it can, activates the first ticked model, and reports the rest as skipped.
- On an id collision it appends `#2` instead of overwriting your data.
- **Ticking more than ten models in Magpie leaves the extras out of Backglance**, while Magpie's Agents page still lists every ticked one, so the two counts differ.

While connected, switching to another `Magpie · ...` connection is preserved; switching to a non-Magpie one counts as drift and is written back.

## Disconnect and restore

Before the first write the plugin snapshots the three `ai.picks` tasks. On disconnect it restores only what it still controls:

- A pick is restored when it still equals what the plugin wrote, or points at a connection the plugin is about to delete.
- Only connections the plugin recorded are removed; connections you created are always kept.
- Only advanced entries pointing at the plugin's own connections are cleaned up; your overrides stay.

## Where data lives

- Bridge and state: `~/.magpie-agent/backglance/` (`bridge.json`, `state.json` and its `.bak` backup)
- Backglance database (file names stay `hindsight.*.sqlite`): located via `HINDSIGHT_DATA_DIR` → `data_path` in `%APPDATA%\Hindsight\bootstrap.json` → the platform default

State files contain keys needed for restore — do not share them; logs never print keys. A corrupt primary is recovered from the backup; if both are unreadable the plugin stops writing and logs the error.

## Limitations

- Manages only Backglance's AI chat, daily and weekly reports, one account at a time.
- Backglance's settings shape is an internal detail; this version targets `0.12.0`–`0.13.x` and may need to track future upgrades.

## Development

```text
npm test
npm pack --dry-run
```

Needs Node.js 22.5+ and Bun. Tests use temporary directories and SQLite only, never real data.

## License

Source and icon are MIT-licensed; see [`LICENSE`](./LICENSE).
