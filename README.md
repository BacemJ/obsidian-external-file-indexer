# External File Indexer (Obsidian Plugin)

An Obsidian Desktop plugin that scans chosen external directories on your local filesystem and generates a Markdown note in your vault (default folder: `External files indexes`) for every discovered file.

Discovery updates notes when tracked file metadata changes, while preserving the original `discover_date`. A uniquely matching BLAKE3 hash can identify a moved file within the configured directories; its existing note and change history are retained. Files with identical hashes remain separate notes and link to each other.

Notes for files no longer found are retained and marked missing only when their configured source directory was scanned without errors. A confirmed deletion and a later reappearance each add one labeled event to `change_history`; repeated scans do not add duplicate events.

## Generated Note Fields

Each generated note includes YAML frontmatter and a summary table with:

| Frontmatter Key | Description |
| :--- | :--- |
| `filename` | File name including extension |
| `location_inside_directory` | Relative path inside the chosen external directory |
| `chosen_directory` | Absolute path of the chosen external root directory |
| `create_date` | File creation timestamp (ISO 8601) |
| `modification_date` | Last modification timestamp (ISO 8601) |
| `discover_date` | Timestamp when the plugin discovered the file (preserved on updates) |
| `filetype` | File extension without leading dot (`none` if extensionless) |
| `size_bytes` | File size in bytes |
| `blake_hash` | Hexadecimal BLAKE3 (256-bit) hash |
| `change_history` | Previous metadata, editable reasons, and `modified`, `deleted`, or `reappeared` event type |
| `file_status` | `present` or `missing`, based on the latest complete scan |
| `duplicate_notes` | Links to other indexed files with the same BLAKE3 hash |

Reasons entered in the generated **Change history** table are copied to the
matching `change_history` frontmatter entry the next time discovery runs.
If a file's metadata changes while it is missing, its reappearance event records
the last indexed metadata without adding a duplicate metadata-change entry.

## Build & Installation

1. Extract this folder and install dependencies:
   ```bash
   npm install
   npm run build
   ```
2. Copy `manifest.json`, `main.js`, `mupdf-runtime.mjs`, `mupdf-wasm.wasm`, and `styles.css` into your vault's `.obsidian/plugins/external-file-indexer/` directory.
3. Reload Obsidian, enable **External File Indexer** under **Settings → Community plugins**, and add your external directories in the plugin's settings tab.
4. Click the **Discover external files** ribbon icon or run **External File Indexer: Discover external files and prepare notes** from the Command Palette.

The PDF raster analyzer uses MuPDF.js, which is distributed under AGPL-3.0-or-later
or a commercial license. Review its licensing requirements before distributing
the bundled plugin.
