import * as fs from 'fs';
import * as path from 'path';
import { computeBlake3Hash } from './blake';

export interface DiscoveredFile {
	filename: string;
	locationInsideDirectory: string;
	chosenDirectory: string;
	fullPath: string;
	createDate: string;
	modificationDate: string;
	discoverDate: string;
	filetype: string;
	sizeBytes: number;
	blakeHash: string;
}

export interface ScanOptions {
	recursive: boolean;
	includeHiddenFiles: boolean;
	ignorePatterns: string[];
}

export interface ScanResult {
	files: DiscoveredFile[];
	errors: Array<{ path: string; error: string }>;
	completedDirectories: string[];
}

function shouldIgnore(name: string, ignorePatterns: string[], includeHidden: boolean): boolean {
	if (!includeHidden && name.startsWith('.')) {
		return true;
	}
	const lower = name.toLowerCase();
	for (const rawPattern of ignorePatterns) {
		const pattern = rawPattern.trim().toLowerCase();
		if (!pattern) continue;
		if (pattern.startsWith('*')) {
			if (lower.endsWith(pattern.slice(1))) return true;
		} else if (lower === pattern) {
			return true;
		}
	}
	return false;
}

function getFiletype(filename: string): string {
	const ext = path.extname(filename);
	if (!ext || ext === '.') {
		return 'none';
	}
	return ext.slice(1).toLowerCase();
}

function toPosixRelative(rootDir: string, fullPath: string): string {
	const rel = path.relative(rootDir, fullPath);
	return rel.split(path.sep).join('/');
}

export async function discoverFilesInDirectories(
	directories: string[],
	options: ScanOptions
): Promise<ScanResult> {
	const files: DiscoveredFile[] = [];
	const errors: Array<{ path: string; error: string }> = [];
	const completedDirectories: string[] = [];

	for (const rawDir of directories) {
		const chosenDir = rawDir.trim();
		if (!chosenDir) continue;

		const errorCountBeforeScan = errors.length;
		const resolvedRoot = path.resolve(chosenDir);
		try {
			const rootStat = await fs.promises.stat(resolvedRoot);
			if (!rootStat.isDirectory()) {
				errors.push({ path: chosenDir, error: 'Path is not a directory' });
				continue;
			}
		} catch (err) {
			errors.push({
				path: chosenDir,
				error: err instanceof Error ? err.message : String(err),
			});
			continue;
		}

		const queue: string[] = [resolvedRoot];
		while (queue.length > 0) {
			const currentDir = queue.shift()!;
			let entries: fs.Dirent[];
			try {
				entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
			} catch (err) {
				errors.push({
					path: currentDir,
					error: err instanceof Error ? err.message : String(err),
				});
				continue;
			}

			for (const entry of entries) {
				if (shouldIgnore(entry.name, options.ignorePatterns, options.includeHiddenFiles)) {
					continue;
				}
				const fullPath = path.join(currentDir, entry.name);

				if (entry.isSymbolicLink()) {
					continue;
				}

				if (entry.isDirectory()) {
					if (options.recursive) {
						queue.push(fullPath);
					}
					continue;
				}

				if (!entry.isFile()) {
					continue;
				}

				try {
					const stat = await fs.promises.stat(fullPath);
					const blakeHash = await computeBlake3Hash(fullPath);
					const createTime =
						stat.birthtimeMs && stat.birthtimeMs > 0 ? stat.birthtime : stat.ctime;
					const discoverDate = new Date().toISOString();

					files.push({
						filename: entry.name,
						locationInsideDirectory: toPosixRelative(resolvedRoot, path.dirname(fullPath)),
						chosenDirectory: resolvedRoot,
						fullPath,
						createDate: createTime.toISOString(),
						modificationDate: stat.mtime.toISOString(),
						discoverDate,
						filetype: getFiletype(entry.name),
						sizeBytes: stat.size,
						blakeHash,
					});
				} catch (err) {
					errors.push({
						path: fullPath,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
		}

		if (errors.length === errorCountBeforeScan) {
			completedDirectories.push(resolvedRoot);
		}
	}

	return { files, errors, completedDirectories };
}
