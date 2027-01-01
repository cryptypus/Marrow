# Write a Marrow plugin

A plugin is a UTF-8 JSON file that can add Command Palette commands, toolbar
and status-bar buttons, dialogs, and an appearance profile. A command runs
its actions in order when someone invokes it. Manifests labeled `apiVersion: 1`
and `apiVersion: 2` use the same API.

## Make and install a plugin

Save this example as `project-tools.json`.

```json
{
  "apiVersion": 2,
  "id": "project-tools",
  "name": "Project Tools",
  "commands": [
    {
      "id": "open-docs",
      "title": "Open Documentation",
      "actions": [
        { "type": "openBrowser", "url": "https://example.com/" }
      ]
    },
    {
      "id": "uppercase",
      "title": "Uppercase Selection",
      "actions": [
        {
          "type": "script",
          "source": "(text, language) => text.toUpperCase()",
          "input": "selection",
          "output": "replaceSelection"
        }
      ]
    }
  ],
  "toolbar": [{ "label": "Docs", "command": "open-docs" }],
  "statusBar": [{ "label": "Uppercase", "command": "uppercase" }],
  "panels": [
    {
      "id": "tools",
      "title": "Project Tools Panel",
      "text": "Select text in the editor before running Uppercase.",
      "buttons": [{ "label": "Uppercase", "command": "uppercase" }]
    }
  ],
  "appearance": {
    "base": "dark",
    "colors": { "accent": "#79c0ff", "editor": "#101622" },
    "syntax": { "keyword": "#ff9d86", "comment": "#8999ad" },
    "uiFont": "Arial",
    "codeFont": "Consolas",
    "codeSize": 15
  }
}
```

1. Open the Command Palette with Ctrl+Shift+P or Cmd+Shift+P.
2. Run **Plugins: Install from File**, choose your JSON file, and confirm installation.
3. Click **Docs** in the title bar. To try the script, select text and click
   **Uppercase** in the status bar. Use the editor's Undo command to revert it.
4. Run **Project Tools: Project Tools Panel** to open the dialog.
5. Run **Plugins: Choose Appearance** and select **Project Tools** to apply its
   colors and fonts. Select **Use Marrow settings** to restore your usual appearance.

Marrow copies the manifest into the local app profile. To update it, install the
edited file again with the same plugin ID and confirm replacement. To uninstall
it, run **Plugins: Manage Installed Plugins**, select the plugin, and confirm.
Share the JSON file with anyone who wants to install it.

## Plugin Manager

Open the **Plugins** view from the Activity Bar (or press `Ctrl+Shift+X` / `Cmd+Shift+X`) to manage local plugins without a marketplace:

- Search installed plugins by name, ID, description, or author.
- Click **Install from File…** to install or replace a local `.json` manifest, or **Create New Plugin…** to scaffold a starter manifest in the editor.
- Enable or disable any plugin without uninstalling it. Disabling unregisters its commands, shortcuts, buttons, and theme until re-enabled.
- Click any plugin to open its **Plugin Detail** tab with **Details** (including rendered Markdown `readme`), **Feature Contributions** (commands with Run buttons, shortcuts, dialogs, and theme swatches), and **Settings** (live controls for plugin-declared settings).

## Commands and actions

- Set `apiVersion` to `1` or `2`. Both support every feature below.
  A manifest can be up to 64 KiB. A plugin containing only an appearance or
  panels can omit `commands`.
- Plugin and command IDs start with a lowercase ASCII letter and can contain
  lowercase ASCII letters, digits, and hyphens, up to 64 characters. Command IDs
  must be unique within the plugin. Choose a unique plugin ID to avoid replacing
  someone else's plugin.
- `name` and command `title` are nonblank strings of up to 100 characters.
- A plugin defines 1–20 commands. A command defines 1–20 actions. An action
  failure stops the sequence and Marrow reports the error.
- To bind a shortcut, set its command in `keybindings.json` to
  `plugin.<plugin-id>.<command-id>`, for example `plugin.project-tools.find-todos`.

| Action type | Fields | Behavior |
| --- | --- | --- |
| `openBrowser` | Optional `url`, starting with `http://` or `https://` | Opens a fresh side browser tab. With no URL it starts blank. Sites can block embedding. |
| `findInFiles` | Required `query` | Opens Search and searches for the query. |
| `openSettings` | Optional `search` | Opens Settings and applies the search if supplied. |
| `toggleSidebar` | None | Toggles the primary sidebar. |
| `insertText` | `text`, up to 16,000 characters | Replaces the primary selection or inserts at the cursor in a writable text editor. |
| `openPanel` | `panel`, an ID from this plugin's `panels` | Opens the named dialog. Selecting a button runs its command. |
| `script` | `source`, `input`, `output` | Runs a synchronous JavaScript function. |

URL, query and search fields accept nonblank strings of up to 2,048 characters.
Unknown fields are rejected.

### JavaScript

`source` is a JavaScript function expression of up to 16,000 characters. The
function receives `(text, languageId)` and returns a string. Use built-in
JavaScript operations such as regular expressions, JSON, arrays, and string
methods. Imports, asynchronous functions, browser APIs, filesystem access, and
shell commands are outside this API.

| Field | Value | Behavior |
| --- | --- | --- |
| `input` | `none` | Pass an empty string. |
| `input` | `selection` | Pass the active editor's primary selection. |
| `input` | `prompt` | Ask for a line of text. Cancel skips the script and the rest of that command. |
| `output` | `message` | Show up to 4,000 characters of the result in a notification. |
| `output` | `replaceSelection` | Replace the original selection or insert at its cursor. An empty result deletes the selected text. |

The language ID comes from the captured editor when the script uses a selection
or replaces one. Scripts receive at most 131,072 UTF-16 code units and can return
up to the same amount. Each invocation gets its own QuickJS context with a
16 MiB heap limit and a time limit. Scripts run only when invoked. Edits go
through Marrow's undo history and are rejected if the original document changes
before the script finishes.

### UI contributions

- `toolbar` and `statusBar` are lists of up to 20 buttons each. A button has a
  `label` of up to 24 characters and a `command` ID defined by the same plugin.
  Each bar shows up to two plugin buttons directly and puts the rest under
  **More plugin buttons**. The title-bar buttons are hidden in narrow windows.
- `panels` is a list of up to 20 dialogs. Give each an `id`, a `title`, `text`
  of up to 4,000 characters, and optional `buttons`. Panels also get their own
  Command Palette entries with IDs `plugin.<plugin-id>.panel.<panel-id>`.
- `webviews` is a list of up to 10 sandboxed HTML/CSS/JS editor tabs (`id`,
  `title`, `html` up to 64 KiB). Open them via Command Palette
  (`plugin.<plugin-id>.webview.<view-id>`) or the `openWebview` action.
- `sidebarViews` is a list of up to 10 sandboxed HTML/CSS/JS sections rendered
  in the Plugins sidebar.
- `treeViews` is a list of up to 10 collapsible tree views rendered in the
  Plugins sidebar (`id`, `title`, nested `items` up to 4 levels deep) whose
  entries run the plugin's commands on click.
- `menus.editor` adds entries to the editor's right-click context menu under a
  submenu named after the plugin.
- `keybindings` binds keyboard shortcuts (`command`, `key`, optional `mac` and
  `when`) directly into Marrow's shortcut table.
- `settings` declares typed settings (`boolean`, `string`, `number`, `color`,
  `select`) edited in the Plugin Detail **Settings** tab and passed into scripts
  as the 3rd `context` argument `(text, languageId, { pluginId, settings })`.
  Setting `themeColor` on a `color` setting updates that Marrow theme color live.
- `snippets`, `codeLens`, and `decorations` contribute Monaco code snippets,
  inline clickable CodeLens actions, and regex-matched inline decorations.

Inside `webviews` and `sidebarViews`, code runs in `<iframe sandbox="allow-scripts">`
with no DOM or Tauri IPC access. Call `acquireMarrowApi()` (or `acquireVsCodeApi()`)
to receive theme CSS variables and send messages (`runCommand`, `setSetting`,
`setAppearance`, `resetAppearance`, `insertText`, `notify`, `openBrowser`, `getState`).

### Appearance

The appearance is optional and applies only after the user chooses it. Fields
you omit inherit the active Marrow settings or the specified base theme.

| Field | Accepted values |
| --- | --- |
| `base` | `dark`, `mirage`, or `light` |
| `colors` | Six- or eight-digit hex colors such as `#101622` or `#3399ff40` |
| `syntax` | Six-digit hex foreground colors by token |
| `uiFont`, `codeFont` | One installed font family each. Marrow uses its fallback fonts when the family is unavailable. |
| `codeSize` | Code editor font size from 8 to 40 |

Supported `colors` keys are `background`, `sidebar`, `panel`, `editor`,
`text-primary`, `text-secondary`, `accent`, `on-accent`, `border`,
`control-border`, `selection`, `hover`, `active`, `overlay`, `line-number`,
and `line-active`.

Supported `syntax` keys are `comment`, `string`, `regexp`, `number`, `keyword`,
`operator`, `type`, `class`, `function`, `method`, `parameter`, `property`,
`tag`, `attribute.name`, and `attribute.value`.
