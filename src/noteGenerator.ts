import { createHash } from 'crypto';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { App, TFile, normalizePath } from 'obsidian';
import { DiscoveredFile, ScanResult } from './scanner';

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
	'| Change detected at | Previous hash | Previous size (bytes) | Previous modification date | Previous discovery date | Previous creation date | Event | Reason |';
const LEGACY_CHANGE_HISTORY_TABLE_HEADER =
	'| Change detected at | Previous hash | Previous size (bytes) | Previous modification date | Previous discovery date | Previous creation date | Reason |';

export interface FileChangeHistoryEntry {
	blake_hash: string;
	size_bytes: number;
	modification_date: string;
	discover_date: string;
	create_date: string;
	change_discovered_at: string;
	reason: string;
	change_type?: 'modified' | 'deleted' | 'reappeared';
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
			typeof entry.reason !== 'string' ||
			(entry.change_type !== undefined &&
				entry.change_type !== 'modified' &&
				entry.change_type !== 'deleted' &&
				entry.change_type !== 'reappeared')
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
			...(entry.change_type === undefined ? {} : { change_type: entry.change_type }),
		};
	});
}

function createFileChangeHistoryEntry(
	frontmatter: Record<string, unknown> | undefined,
	changeDiscoveredAt: string,
	changeType: FileChangeHistoryEntry['change_type'] = 'modified'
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
		change_type: changeType,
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
			...(entry.change_type
				? [`    change_type: ${escapeYamlString(entry.change_type)}`]
				: []),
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
		'| :--- | :--- | ---: | :--- | :--- | :--- | :--- | :--- |',
		...history.map(
			(entry) =>
				`| ${escapeMarkdownTableCell(entry.change_discovered_at)} | ${escapeMarkdownTableCell(entry.blake_hash)} | ${entry.size_bytes} | ${escapeMarkdownTableCell(entry.modification_date)} | ${escapeMarkdownTableCell(entry.discover_date)} | ${escapeMarkdownTableCell(entry.create_date)} | ${entry.change_type || 'modified'} | ${escapeMarkdownTableCell(entry.reason)} |`
		),
	];
}

function replaceChangeHistorySection(content: string, history: FileChangeHistoryEntry[]): string {
	const lines = content.split(/\r\n|\r|\n/);
	const sectionStart = lines.findIndex((line) => line === '## Change history');
	const sectionEnd = lines.findIndex(
		(line, index) => index > sectionStart && /^#{1,6}\s/.test(line)
	);
	const replacement = renderChangeHistoryTable(history);
	const newline = content.includes('\r\n') ? '\r\n' : '\n';

	if (sectionStart < 0) {
		return `${content.replace(/[\r\n]+$/, '')}${newline}${newline}${replacement.join(newline)}${newline}`;
	}

	return [
		...lines.slice(0, sectionStart),
		...replacement,
		...lines.slice(sectionEnd < 0 ? lines.length : sectionEnd),
	].join(newline);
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
	const headerIndex = lines.findIndex(
		(line) =>
			line === CHANGE_HISTORY_TABLE_HEADER || line === LEGACY_CHANGE_HISTORY_TABLE_HEADER
	);
	if (headerIndex < 0 || !lines[headerIndex + 1]?.startsWith('|')) return undefined;
	const reasonColumn =
		lines[headerIndex] === LEGACY_CHANGE_HISTORY_TABLE_HEADER ? 6 : 7;

	const reasons: string[] = [];
	for (const line of lines.slice(headerIndex + 2)) {
		if (!line.startsWith('|')) break;

		const cells = splitMarkdownTableRow(line);
		if (cells.length !== reasonColumn + 1) return undefined;

		reasons.push(cells[reasonColumn].replace(/\\([\\|])/g, '$1').replace(/<br>/g, '\n'));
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
	namingStrategy: NoteNamingStrategy,
	disambiguator?: string
): string {
	const cleanOutput = normalizePath(outputFolder.trim() || DEFAULT_OUTPUT_FOLDER);
	const rootFolderName = sanitizeSegment(path.basename(file.chosenDirectory) || 'root');
	const safeFilename = sanitizeSegment(file.filename);
	const filenameSuffix = disambiguator ? ` [${disambiguator}]` : '';

	if (namingStrategy === 'filename_with_hash') {
		const shortHash = file.blakeHash.slice(0, 8);
		return normalizePath(`${cleanOutput}/${safeFilename} (${shortHash})${filenameSuffix}.md`);
	}

	const relParts = file.locationInsideDirectory
		.split('/')
		.filter(Boolean)
		.map(sanitizeSegment);
	const relPath = [...relParts, `${safeFilename}${filenameSuffix}`].join('/');
	return normalizePath(`${cleanOutput}/${rootFolderName}/${relPath}.md`);
}

export function renderFileNoteContent(
	file: DiscoveredFile,
	preservedDiscoverDate?: string,
	changeHistory: FileChangeHistoryEntry[] = [],
	duplicateNotePaths: string[] = []
): string {
	const discoverDate = preservedDiscoverDate || file.discoverDate;
	const externalFileUrl = pathToFileURL(file.fullPath).href;
	const externalDirectoryUrl = pathToFileURL(`${path.dirname(file.fullPath)}${path.sep}`).href;
	const duplicateNoteLinks = duplicateNotePaths.map(toNoteLink);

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
		'file_status: "present"',
		...(duplicateNoteLinks.length === 0
			? ['duplicate_notes: []']
			: ['duplicate_notes:', ...duplicateNoteLinks.map((link) => `  - ${escapeYamlString(link)}`)]),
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

function canonicalExternalPath(value: string): string {
	const resolved = path.resolve(value);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canonicalVaultPath(value: string): string {
	const normalized = normalizePath(value);
	return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function pathDisambiguator(file: DiscoveredFile, length = 10): string {
	return createHash('sha256')
		.update(canonicalExternalPath(file.fullPath))
		.digest('hex')
		.slice(0, length);
}

function deduplicateDiscoveredFiles(files: DiscoveredFile[]): DiscoveredFile[] {
	const uniqueFiles = new Map<string, DiscoveredFile>();
	for (const file of files) {
		const key = canonicalExternalPath(file.fullPath);
		if (!uniqueFiles.has(key)) uniqueFiles.set(key, file);
	}
	return [...uniqueFiles.values()];
}

function createSyncItems(
	files: DiscoveredFile[],
	outputFolder: string,
	namingStrategy: NoteNamingStrategy
): SyncItem[] {
	const items = deduplicateDiscoveredFiles(files).map((file) => ({
		file,
		targetPath: buildTargetNotePath(file, outputFolder, namingStrategy),
	}));
	const targetGroups = new Map<string, SyncItem[]>();
	for (const item of items) {
		const key = canonicalVaultPath(item.targetPath);
		const group = targetGroups.get(key) || [];
		group.push(item);
		targetGroups.set(key, group);
	}

	for (const group of targetGroups.values()) {
		if (group.length < 2) continue;
		for (const item of group) {
			item.targetPath = buildTargetNotePath(
				item.file,
				outputFolder,
				namingStrategy,
				pathDisambiguator(item.file)
			);
		}
	}

	const uniqueTargets = new Set<string>();
	for (const item of items) {
		const key = canonicalVaultPath(item.targetPath);
		if (uniqueTargets.has(key)) {
			throw new Error(`Cannot create a unique note path for ${item.file.fullPath}.`);
		}
		uniqueTargets.add(key);
	}
	return items;
}

function getManagedNotes(app: App, outputFolder: string): ManagedNote[] {
	const folder = normalizePath(outputFolder.trim() || DEFAULT_OUTPUT_FOLDER).replace(/\/+$/, '');
	const folderPrefix = folder ? `${canonicalVaultPath(folder)}/` : '';
	const managedNotes: ManagedNote[] = [];

	for (const file of app.vault.getMarkdownFiles()) {
		if (folderPrefix && !canonicalVaultPath(file.path).startsWith(folderPrefix)) continue;

		const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
		if (
			!isRecord(frontmatter) ||
			typeof frontmatter.full_path !== 'string' ||
			typeof frontmatter.chosen_directory !== 'string' ||
			typeof frontmatter.blake_hash !== 'string'
		) {
			continue;
		}

		managedNotes.push({
			file,
			frontmatter,
			fullPath: frontmatter.full_path,
			chosenDirectory: frontmatter.chosen_directory,
			blakeHash: frontmatter.blake_hash,
		});
	}
	return managedNotes;
}

function toNoteLink(notePath: string): string {
	return `[[${notePath.replace(/\.md$/i, '')}]]`;
}

function getDuplicateNotePaths(items: SyncItem[], item: SyncItem): string[] {
	return items
		.filter(
			other =>
				other !== item &&
				other.file.blakeHash === item.file.blakeHash
		)
		.map(other => other.targetPath)
		.sort();
}

function hasExpectedDuplicateNotes(frontmatter: Record<string, unknown>, expected: string[]): boolean {
	const current = frontmatter.duplicate_notes;
	return (
		Array.isArray(current) &&
		current.length === expected.length &&
		current.every((value, index) => value === expected[index])
	);
}

async function setManagedNoteState(
	app: App,
	file: TFile,
	status: 'present' | 'missing',
	duplicateNotes?: string[],
	changeHistory?: FileChangeHistoryEntry[]
): Promise<void> {
	await app.fileManager.processFrontMatter(file, (frontmatter) => {
		frontmatter.file_status = status;
		if (duplicateNotes) frontmatter.duplicate_notes = duplicateNotes;
		if (changeHistory) frontmatter.change_history = changeHistory;
	});
}

export interface NoteSyncStats {
	created: number;
	updated: number;
	skipped: number;
	missing: number;
}

interface ManagedNote {
	file: TFile;
	frontmatter: Record<string, unknown>;
	fullPath: string;
	chosenDirectory: string;
	blakeHash: string;
}

interface SyncItem {
	file: DiscoveredFile;
	targetPath: string;
	existingNote?: ManagedNote;
}

/**
 * Syncs discovered files to the vault, reconciling unique moves, duplicates, and missing files.
 * Missing status is applied only to notes whose source directory completed scanning.
 */
export async function syncDiscoveredFilesToVault(
	app: App,
	scanResult: ScanResult,
	outputFolder: string,
	namingStrategy: NoteNamingStrategy
): Promise<NoteSyncStats> {
	const stats: NoteSyncStats = { created: 0, updated: 0, skipped: 0, missing: 0 };
	const items = createSyncItems(scanResult.files, outputFolder, namingStrategy);
	const managedNotes = getManagedNotes(app, outputFolder);
	const currentSourcePaths = new Set(items.map((item) => canonicalExternalPath(item.file.fullPath)));
	const completedRoots = new Set(
		scanResult.completedDirectories.map((directory) => canonicalExternalPath(directory))
	);
	const notesBySourcePath = new Map<string, ManagedNote[]>();
	const notesByHash = new Map<string, ManagedNote[]>();
	for (const note of managedNotes) {
		const sourcePathKey = canonicalExternalPath(note.fullPath);
		const sourcePathGroup = notesBySourcePath.get(sourcePathKey) || [];
		sourcePathGroup.push(note);
		notesBySourcePath.set(sourcePathKey, sourcePathGroup);

		const hashGroup = notesByHash.get(note.blakeHash) || [];
		hashGroup.push(note);
		notesByHash.set(note.blakeHash, hashGroup);
	}

	const assignedNotes = new Set<TFile>();
	for (const item of items) {
		const matches = notesBySourcePath.get(canonicalExternalPath(item.file.fullPath)) || [];
		const exactMatch = matches.find((note) => !assignedNotes.has(note.file));
		if (exactMatch) {
			item.existingNote = exactMatch;
			assignedNotes.add(exactMatch.file);
		}
	}

	const itemsByHash = new Map<string, SyncItem[]>();
	for (const item of items) {
		const hashGroup = itemsByHash.get(item.file.blakeHash) || [];
		hashGroup.push(item);
		itemsByHash.set(item.file.blakeHash, hashGroup);
	}
	for (const item of items) {
		if (item.existingNote) continue;
		const oldHashMatches = notesByHash.get(item.file.blakeHash) || [];
		const newHashMatches = itemsByHash.get(item.file.blakeHash) || [];
		if (oldHashMatches.length !== 1 || newHashMatches.length !== 1) continue;

		const possibleMove = oldHashMatches[0];
		if (
			assignedNotes.has(possibleMove.file) ||
			currentSourcePaths.has(canonicalExternalPath(possibleMove.fullPath)) ||
			!completedRoots.has(canonicalExternalPath(possibleMove.chosenDirectory))
		) {
			continue;
		}
		item.existingNote = possibleMove;
		assignedNotes.add(possibleMove.file);
	}

	for (const item of items) {
		const occupied = app.vault.getAbstractFileByPath(item.targetPath);
		if (!occupied || occupied === item.existingNote?.file) continue;

		item.targetPath = buildTargetNotePath(
			item.file,
			outputFolder,
			namingStrategy,
			pathDisambiguator(item.file, 64)
		);
		const disambiguated = app.vault.getAbstractFileByPath(item.targetPath);
		if (disambiguated && disambiguated !== item.existingNote?.file) {
			throw new Error(
				`Cannot create a unique note path for ${item.file.fullPath}; ${item.targetPath} already exists.`
			);
		}
	}

	for (const item of items) {
		const { file } = item;
		const targetPath = item.targetPath;
		const parentDir = path.posix.dirname(targetPath);
		if (parentDir && parentDir !== '.') {
			await ensureFolderExists(app, parentDir);
		}

		const duplicateNotePaths = getDuplicateNotePaths(items, item);
		const duplicateNotes = duplicateNotePaths.map(toNoteLink);
		let existingNote = item.existingNote;
		if (!existingNote) {
			const existing = app.vault.getAbstractFileByPath(targetPath);
			if (existing) {
				if (!(existing instanceof TFile)) {
					throw new Error(`Cannot create a note for ${file.fullPath}: ${targetPath} is not a file.`);
				}
				const frontmatter = app.metadataCache.getFileCache(existing)?.frontmatter;
				if (
					isRecord(frontmatter) &&
					typeof frontmatter.full_path === 'string' &&
					typeof frontmatter.chosen_directory === 'string' &&
					typeof frontmatter.blake_hash === 'string'
				) {
					existingNote = {
						file: existing,
						frontmatter,
						fullPath: frontmatter.full_path,
						chosenDirectory: frontmatter.chosen_directory,
						blakeHash: frontmatter.blake_hash,
					};
					assignedNotes.add(existing);
				}
			}
		}

		if (!existingNote) {
			const content = renderFileNoteContent(file, undefined, [], duplicateNotePaths);
			await app.vault.create(targetPath, content);
			stats.created += 1;
			continue;
		}

		const oldNotePath = existingNote.file.path;
		if (oldNotePath !== targetPath) {
			await app.fileManager.renameFile(existingNote.file, targetPath);
		}
		const relocatedNote = app.vault.getAbstractFileByPath(targetPath);
		const existingFile = relocatedNote instanceof TFile ? relocatedNote : existingNote.file;
		const existingFrontmatter = existingNote.frontmatter;
		const existingDiscoverDate =
			typeof existingFrontmatter?.discover_date === 'string'
				? existingFrontmatter.discover_date
				: undefined;
		const changeHistory = readChangeHistory(existingFrontmatter?.change_history);
		const tableReasons = readChangeHistoryTableReasons(await app.vault.cachedRead(existingFile));
		const updatedChangeHistory = applyTableReasons(changeHistory, tableReasons);

		const sameModDate = existingFrontmatter?.modification_date === file.modificationDate;
		const sameHash = existingFrontmatter?.blake_hash === file.blakeHash;
		const sameSize = existingFrontmatter?.size_bytes === file.sizeBytes;
		const metadataChanged = !(sameModDate && sameHash && sameSize);
		const isReappearing = existingFrontmatter.file_status === 'missing';
		const sourcePathChanged =
			canonicalExternalPath(existingNote.fullPath) !== canonicalExternalPath(file.fullPath);
		const notePathChanged = oldNotePath !== targetPath;
		const needsContentRefresh =
			metadataChanged || isReappearing || sourcePathChanged || notePathChanged;
		if (!needsContentRefresh) {
			const reasonsChanged = haveChangeHistoryReasonsChanged(changeHistory, updatedChangeHistory);
			const statusChanged = existingFrontmatter.file_status !== 'present';
			const duplicateNotesChanged = !hasExpectedDuplicateNotes(existingFrontmatter, duplicateNotes);
			if (reasonsChanged || statusChanged || duplicateNotesChanged) {
				await setManagedNoteState(
					app,
					existingFile,
					'present',
					duplicateNotes,
					reasonsChanged ? updatedChangeHistory : undefined
				);
				stats.updated += 1;
				continue;
			}
			stats.skipped += 1;
			continue;
		}

		let historyToRender = updatedChangeHistory;
		if (isReappearing) {
			historyToRender = [
				...updatedChangeHistory,
				createFileChangeHistoryEntry(
					existingFrontmatter,
					file.discoverDate,
					'reappeared'
				),
			];
		} else if (metadataChanged) {
			historyToRender = [
				...updatedChangeHistory,
				createFileChangeHistoryEntry(existingFrontmatter, file.discoverDate),
			];
		}
		const content = renderFileNoteContent(
			file,
			existingDiscoverDate,
			historyToRender,
			duplicateNotePaths
		);
		await app.vault.modify(existingFile, content);
		stats.updated += 1;
	}

	for (const note of managedNotes) {
		if (
			currentSourcePaths.has(canonicalExternalPath(note.fullPath)) ||
			assignedNotes.has(note.file) ||
			!completedRoots.has(canonicalExternalPath(note.chosenDirectory)) ||
			note.frontmatter.file_status === 'missing'
		) {
			continue;
		}
		const changeHistory = readChangeHistory(note.frontmatter.change_history);
		const content = await app.vault.cachedRead(note.file);
		const tableReasons = readChangeHistoryTableReasons(content);
		const updatedChangeHistory = applyTableReasons(changeHistory, tableReasons);
		const deletedHistory = [
			...updatedChangeHistory,
			createFileChangeHistoryEntry(
				note.frontmatter,
				new Date().toISOString(),
				'deleted'
			),
		];
		await app.vault.modify(
			note.file,
			replaceChangeHistorySection(content, deletedHistory)
		);
		await setManagedNoteState(app, note.file, 'missing', undefined, deletedHistory);
		stats.missing += 1;
	}

	return stats;
}
