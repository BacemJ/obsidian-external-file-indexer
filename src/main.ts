import { Notice, Plugin } from 'obsidian';
import { discoverFilesInDirectories } from './scanner';
import { syncDiscoveredFilesToVault } from './noteGenerator';
import {
	DEFAULT_SETTINGS,
	ExternalFileIndexerSettingTab,
	ExternalFileIndexerSettings,
} from './settings';

export default class ExternalFileIndexerPlugin extends Plugin {
	settings: ExternalFileIndexerSettings;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addRibbonIcon('folder-search', 'Discover external files', async () => {
			await this.runDiscovery();
		});

		this.addCommand({
			id: 'discover-external-files',
			name: 'Discover external files and prepare notes',
			callback: async () => {
				await this.runDiscovery();
			},
		});

		this.addSettingTab(new ExternalFileIndexerSettingTab(this.app, this));
	}

	async runDiscovery(): Promise<void> {
		if (this.settings.externalDirectories.length === 0) {
			new Notice(
				'No external directories configured. Add at least one directory in External File Indexer settings.'
			);
			return;
		}

		new Notice(
			`Scanning ${this.settings.externalDirectories.length} external director${
				this.settings.externalDirectories.length === 1 ? 'y' : 'ies'
			}…`
		);

		const ignorePatterns = this.settings.ignorePatterns
			.split(',')
			.map((p) => p.trim())
			.filter(Boolean);

		const scanResult = await discoverFilesInDirectories(this.settings.externalDirectories, {
			recursive: this.settings.recursive,
			includeHiddenFiles: this.settings.includeHiddenFiles,
			ignorePatterns,
		});

		const syncStats = await syncDiscoveredFilesToVault(
			this.app,
			scanResult,
			this.settings.outputFolder,
			this.settings.noteNamingStrategy
		);

		const errorSuffix =
			scanResult.errors.length > 0 ? ` (${scanResult.errors.length} error(s) logged)` : '';
		if (scanResult.errors.length > 0) {
			console.warn('External File Indexer scan errors:', scanResult.errors);
		}

		new Notice(
			`Discovery complete: ${scanResult.files.length} file(s) found — ${syncStats.created} created, ${syncStats.updated} updated, ${syncStats.skipped} skipped, ${syncStats.missing} marked missing${errorSuffix}.`,
			8000
		);
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}
