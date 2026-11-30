import * as path from 'path';
import { pathToFileURL } from 'url';
import { App, TFile, normalizePath } from 'obsidian';
import { DiscoveredFile } from './scanner';

export type NoteNamingStrategy = 'relative_path' | 'filename_with_hash';

const DEFAULT_OUTPUT_FOLDER = 'External files indexes';

const OBSIDIAN_EMBED_FILETYPES = new Set([
	'avif',
	'bmp',
	'gif',
	'jpeg',
	'jpg',
	'png',
	'svg',
	'webp',
]);

const CHANGE_HISTORY_TABLE_HEADER =
	'| Change detected at | Previous hash | Previous size (bytes) | Previous modification date | Previous discovery date | Previous creation date | Reason |';

export interface FileChangeHistoryEntry {
	blake_hash: string;
	size_bytes: number;
	modification_date: string;
	discover_date: string;
	create_date: string;
	change_discovered_at: string;
	reason: string;
}

export function isSupportedObsidianEmbedFiletype(filetype: string): boolean {
	return OBSIDIAN_EMBED_FILETYPES.has(filetype.trim().toLowerCase());
}

export function renderExternalFileLink(filetype: string, externalFileUrl: string): string {
	const link = `[link to a file](<${externalFileUrl}>)`;
	return isSupportedObsidianEmbedFiletype(filetype) ? `!${link}` : link;
}

function escapeYamlString(value: string): string {
	const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
	return `"${escaped}"`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readChangeHistory(value: unknown): FileChangeHistoryEntry[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error('Cannot preserve file change history: change_history frontmatter must be a list.');
	}

	return value.map((entry, index) => {
		if (
			!isRecord(entry) ||
			typeof entry.blake_hash !== 'string' ||
			typeof entry.size_bytes !== 'number' ||
			typeof entry.modification_date !== 'string' ||
			typeof entry.discover_date !== 'string' ||
			typeof entry.create_date !== 'string' ||
			typeof entry.change_discovered_at !== 'string' ||
			typeof entry.reason !== 'string'
		) {
			throw new Error(`Cannot preserve file change history: entry ${index + 1} is invalid.`);
		}

		return {
			blake_hash: entry.blake_hash,
			size_bytes: entry.size_bytes,
			modification_date: entry.modification_date,
			discover_date: entry.discover_date,
			create_date: entry.create_date,
			change_discovered_at: entry.change_discovered_at,
			reason: entry.reason,
		};
	});
}

function createFileChangeHistoryEntry(
	frontmatter: Record<string, unknown> | undefined,
	changeDiscoveredAt: string
): FileChangeHistoryEntry {
	if (
		!frontmatter ||
		typeof frontmatter.blake_hash !== 'string' ||
		typeof frontmatter.size_bytes !== 'number' ||
		typeof frontmatter.modification_date !== 'string' ||
		typeof frontmatter.discover_date !== 'string' ||
		typeof frontmatter.create_date !== 'string'
	) {
		throw new Error('Cannot preserve file change history: existing note metadata is incomplete.');
	}

	return {
		blake_hash: frontmatter.blake_hash,
		size_bytes: frontmatter.size_bytes,
		modification_date: frontmatter.modification_date,
		discover_date: frontmatter.discover_date,
		create_date: frontmatter.create_date,
		change_discovered_at: changeDiscoveredAt,
		reason: '',
	};
}

function renderChangeHistoryFrontmatter(history: FileChangeHistoryEntry[]): string[] {
	if (history.length === 0) return ['change_history: []'];

	const lines = ['change_history:'];
	for (const entry of history) {
		lines.push(
			`  - blake_hash: ${escapeYamlString(entry.blake_hash)}`,
			`    size_bytes: ${entry.size_bytes}`,
			`    modification_date: ${escapeYamlString(entry.modification_date)}`,
			`    discover_date: ${escapeYamlString(entry.discover_date)}`,
			`    create_date: ${escapeYamlString(entry.create_date)}`,
			`    change_discovered_at: ${escapeYamlString(entry.change_discovered_at)}`,
			`    reason: ${escapeYamlString(entry.reason)}`
		);
	}
	return lines;
}

function escapeMarkdownTableCell(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/\|/g, '\\|')
		.replace(/\r\n|\r|\n/g, '<br>');
}

function renderChangeHistoryTable(history: FileChangeHistoryEntry[]): string[] {
	if (history.length === 0) {
		return ['## Change history', '', 'No changes detected.'];
	}

	return [
		'## Change history',
		'',
		CHANGE_HISTORY_TABLE_HEADER,
		'| :--- | :--- | ---: | :--- | :--- | :--- | :--- |',
		...history.map(
			(entry) =>
				`| ${escapeMarkdownTableCell(entry.change_discovered_at)} | ${escapeMarkdownTableCell(entry.blake_hash)} | ${entry.size_bytes} | ${escapeMarkdownTableCell(entry.modification_date)} | ${escapeMarkdownTableCell(entry.discover_date)} | ${escapeMarkdownTableCell(entry.create_date)} | ${escapeMarkdownTableCell(entry.reason)} |`
		),
	];
}

function splitMarkdownTableRow(line: string): string[] {
	const cells: string[] = [];
	let cell = '';
	let escaped = false;

	for (const character of line.trim().slice(1, -1)) {
		if (character === '|' && !escaped) {
			cells.push(cell.trim());
			cell = '';
		} else {
			cell += character;
		}

		if (character === '\\') {
			escaped = !escaped;
		} else {
			escaped = false;
		}
	}

	cells.push(cell.trim());
	return cells;
}

function readChangeHistoryTableReasons(content: string): string[] | undefined {
	const lines = content.split(/\r\n|\r|\n/);
	const headerIndex = lines.indexOf(CHANGE_HISTORY_TABLE_HEADER);
	if (headerIndex < 0 || !lines[headerIndex + 1]?.startsWith('|')) return undefined;

	const reasons: string[] = [];
	for (const line of lines.slice(headerIndex + 2)) {
		if (!line.startsWith('|')) break;

		const cells = splitMarkdownTableRow(line);
		if (cells.length !== 7) return undefined;

		reasons.push(cells[6].replace(/\\([\\|])/g, '$1').replace(/<br>/g, '\n'));
	}
	return reasons;
}

function applyTableReasons(
	history: FileChangeHistoryEntry[],
	tableReasons: string[] | undefined
): FileChangeHistoryEntry[] {
	if (!tableReasons || tableReasons.length !== history.length) return history;
	return history.map((entry, index) => ({ ...entry, reason: tableReasons[index] }));
}

function haveChangeHistoryReasonsChanged(
	before: FileChangeHistoryEntry[],
	after: FileChangeHistoryEntry[]
): boolean {
	return before.some((entry, index) => entry.reason !== after[index]?.reason);
}

function sanitizeSegment(segment: string): string {
	return segment.replace(/[\\/:*?"<>|]/g, '_').trim() || '_';
}

export function buildTargetNotePath(
	file: DiscoveredFile,
	outputFolder: string,
	namingStrategy: NoteNamingStrategy
): string {
	const cleanOutput = normalizePath(outputFolder.trim() || DEFAULT_OUTPUT_FOLDER);
	const rootFolderName = sanitizeSegment(path.basename(file.chosenDirectory) || 'root');

	if (namingStrategy === 'filename_with_hash') {
		const shortHash = file.blakeHash.slice(0, 8);
		const safeName = sanitizeSegment(file.filename);
		return normalizePath(`${cleanOutput}/${safeName} (${shortHash}).md`);
	}

	const relParts = file.locationInsideDirectory
		.split('/')
		.filter(Boolean)
		.map(sanitizeSegment);
	const relPath = [...relParts, sanitizeSegment(file.filename)].join('/');
	return normalizePath(`${cleanOutput}/${rootFolderName}/${relPath}.md`);
}

export function renderFileNoteContent(
	file: DiscoveredFile,
	preservedDiscoverDate?: string,
	changeHistory: FileChangeHistoryEntry[] = []
): string {
	const discoverDate = preservedDiscoverDate || file.discoverDate;
	const externalFileUrl = pathToFileURL(file.fullPath).href;
	const externalDirectoryUrl = pathToFileURL(`${path.dirname(file.fullPath)}${path.sep}`).href;

	const lines = [
		'---',
		`filename: ${escapeYamlString(file.filename)}`,
		`location_inside_directory: ${escapeYamlString(file.locationInsideDirectory)}`,
		`chosen_directory: ${escapeYamlString(file.chosenDirectory)}`,
		`create_date: ${escapeYamlString(file.createDate)}`,
		`modification_date: ${escapeYamlString(file.modificationDate)}`,
		`discover_date: ${escapeYamlString(discoverDate)}`,
		`filetype: ${escapeYamlString(file.filetype)}`,
		`size_bytes: ${file.sizeBytes}`,
		`blake_hash: ${escapeYamlString(file.blakeHash)}`,
		`full_path: ${escapeYamlString(file.fullPath)}`,
		...renderChangeHistoryFrontmatter(changeHistory),
		'---',
		'',
		`# ${file.filename}`,
		'',
		'| Field | Value |',
		'| :--- | :--- |',
		`| **Filename** | \`${file.filename}\` |`,
		`| **External file** | ${renderExternalFileLink(file.filetype, externalFileUrl)} |`,
		`| **Containing directory** | [link to a directory](<${externalDirectoryUrl}>) |`,
		`| **Location inside directory** | \`${file.locationInsideDirectory}\` |`,
		`| **Chosen directory** | \`${file.chosenDirectory}\` |`,
		`| **Create date** | ${file.createDate} |`,
		`| **Modification date** | ${file.modificationDate} |`,
		`| **Discover date** | ${discoverDate} |`,
		`| **Filetype** | \`${file.filetype}\` |`,
		`| **Size (bytes)** | ${file.sizeBytes} |`,
		`| **BLAKE3 hash** | \`${file.blakeHash}\` |`,
		'',
		...renderChangeHistoryTable(changeHistory),
		'',
	];

	return lines.join('\n');
}

async function ensureFolderExists(app: App, folderPath: string): Promise<void> {
	const normalized = normalizePath(folderPath);
	if (!normalized || normalized === '.') return;

	const parts = normalized.split('/');
	let current = '';
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		const existing = app.vault.getAbstractFileByPath(current);
		if (!existing) {
			await app.vault.createFolder(current);
		}
	}
}

export interface NoteSyncStats {
	created: number;
	updated: number;
	skipped: number;
}

/**
 * Syncs discovered files to the vault.
 * Existing notes are updated when tracked file metadata changes, preserving the original
 * discover_date and recording the prior metadata in change_history.
 */
export async function syncDiscoveredFilesToVault(
	app: App,
	files: DiscoveredFile[],
	outputFolder: string,
	namingStrategy: NoteNamingStrategy
): Promise<NoteSyncStats> {
	const stats: NoteSyncStats = { created: 0, updated: 0, skipped: 0 };

	for (const file of files) {
		const targetPath = buildTargetNotePath(file, outputFolder, namingStrategy);
		const parentDir = path.posix.dirname(targetPath);
		if (parentDir && parentDir !== '.') {
			await ensureFolderExists(app, parentDir);
		}

		const existing = app.vault.getAbstractFileByPath(targetPath);
		if (!existing) {
			const content = renderFileNoteContent(file);
			await app.vault.create(targetPath, content);
			stats.created += 1;
			continue;
		}

		if (!(existing instanceof TFile)) {
			stats.skipped += 1;
			continue;
		}

		const cache = app.metadataCache.getFileCache(existing);
		const existingFrontmatter = cache?.frontmatter;
		const existingDiscoverDate =
			typeof existingFrontmatter?.discover_date === 'string'
				? existingFrontmatter.discover_date
				: undefined;
		const changeHistory = readChangeHistory(existingFrontmatter?.change_history);
		const tableReasons = readChangeHistoryTableReasons(await app.vault.cachedRead(existing));
		const updatedChangeHistory = applyTableReasons(changeHistory, tableReasons);

		const sameModDate = existingFrontmatter?.modification_date === file.modificationDate;
		const sameHash = existingFrontmatter?.blake_hash === file.blakeHash;
		const sameSize = existingFrontmatter?.size_bytes === file.sizeBytes;
		if (sameModDate && sameHash && sameSize) {
			if (haveChangeHistoryReasonsChanged(changeHistory, updatedChangeHistory)) {
				await app.fileManager.processFrontMatter(existing, (frontmatter) => {
					frontmatter.change_history = updatedChangeHistory;
				});
				stats.updated += 1;
				continue;
			}
			stats.skipped += 1;
			continue;
		}

		const previousVersion = createFileChangeHistoryEntry(
			existingFrontmatter,
			file.discoverDate
		);
		const content = renderFileNoteContent(file, existingDiscoverDate, [
			...updatedChangeHistory,
			previousVersion,
		]);
		await app.vault.modify(existing, content);
		stats.updated += 1;
	}

	return stats;
}
