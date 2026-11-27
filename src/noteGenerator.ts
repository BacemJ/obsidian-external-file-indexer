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
	preservedDiscoverDate?: string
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
 * Existing notes are always updated only if modification_date or blake_hash changed,
 * preserving the original discover_date.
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

		const sameModDate = existingFrontmatter?.modification_date === file.modificationDate;
		const sameHash = existingFrontmatter?.blake_hash === file.blakeHash;
		if (sameModDate && sameHash) {
			stats.skipped += 1;
			continue;
		}

		const content = renderFileNoteContent(file, existingDiscoverDate);
		await app.vault.modify(existing, content);
		stats.updated += 1;
	}

	return stats;
}
