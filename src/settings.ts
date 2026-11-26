import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type ExternalFileIndexerPlugin from './main';
import type { NoteNamingStrategy } from './noteGenerator';

export interface ExternalFileIndexerSettings {
	externalDirectories: string[];
	outputFolder: string;
	recursive: boolean;
	includeHiddenFiles: boolean;
	ignorePatterns: string;
	noteNamingStrategy: NoteNamingStrategy;
}

export const DEFAULT_SETTINGS: ExternalFileIndexerSettings = {
	externalDirectories: [],
	outputFolder: 'External files indexes',
	recursive: true,
	includeHiddenFiles: false,
	ignorePatterns: 'node_modules, .git, .DS_Store, Thumbs.db',
	noteNamingStrategy: 'relative_path',
};

async function pickExternalDirectory(): Promise<string | null> {
	try {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const electron = require('electron');
		const dialog =
			electron?.remote?.dialog ??
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			require('@electron/remote')?.dialog;
		if (!dialog) return null;

		const result = await dialog.showOpenDialog({
			properties: ['openDirectory', 'multiSelections'],
		});
		if (result.canceled || !result.filePaths?.length) {
			return null;
		}
		return result.filePaths[0];
	} catch {
		return null;
	}
}

export class ExternalFileIndexerSettingTab extends PluginSettingTab {
	plugin: ExternalFileIndexerPlugin;

	constructor(app: App, plugin: ExternalFileIndexerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl('h2', { text: 'External File Indexer' });

		containerEl.createEl('h3', { text: 'Chosen External Directories' });

		let manualPath = '';
		new Setting(containerEl)
			.setName('Add external directory')
			.setDesc('Choose a folder using the system picker or enter an absolute path.')
			.addText((text) =>
				text.setPlaceholder('/path/to/external/folder').onChange((value) => {
					manualPath = value.trim();
				})
			)
			.addButton((btn) =>
				btn.setButtonText('Add Path').onClick(async () => {
					if (!manualPath) {
						new Notice('Please enter a directory path first.');
						return;
					}
					if (!this.plugin.settings.externalDirectories.includes(manualPath)) {
						this.plugin.settings.externalDirectories.push(manualPath);
						await this.plugin.saveSettings();
						this.display();
					}
				})
			)
			.addButton((btn) =>
				btn
					.setButtonText('Browse…')
					.setCta()
					.onClick(async () => {
						const picked = await pickExternalDirectory();
						if (!picked) {
							new Notice('No folder selected (or folder picker unavailable — enter path manually).');
							return;
						}
						if (!this.plugin.settings.externalDirectories.includes(picked)) {
							this.plugin.settings.externalDirectories.push(picked);
							await this.plugin.saveSettings();
							this.display();
						}
					})
			);

		if (this.plugin.settings.externalDirectories.length === 0) {
			containerEl.createEl('p', {
				text: 'No external directories configured yet.',
				cls: 'setting-item-description',
			});
		} else {
			for (const dir of this.plugin.settings.externalDirectories) {
				new Setting(containerEl)
					.setName(dir)
					.addButton((btn) =>
						btn
							.setButtonText('Remove')
							.setWarning()
							.onClick(async () => {
								this.plugin.settings.externalDirectories =
									this.plugin.settings.externalDirectories.filter((d) => d !== dir);
								await this.plugin.saveSettings();
								this.display();
							})
					);
			}
		}

		containerEl.createEl('h3', { text: 'Note Output & Scanning' });

		new Setting(containerEl)
			.setName('Vault output folder')
			.setDesc('Folder inside your Obsidian vault where generated file notes will be stored.')
			.addText((text) =>
				text
					.setPlaceholder('External files indexes')
					.setValue(this.plugin.settings.outputFolder)
					.onChange(async (value) => {
						this.plugin.settings.outputFolder = value.trim() || 'External files indexes';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Note naming & folder structure')
			.setDesc('How notes are organized inside the output folder.')
			.addDropdown((drop) =>
				drop
					.addOption('relative_path', 'Mirror directory structure (<root>/<subpath>/<file>.md)')
					.addOption('filename_with_hash', 'Flat folder (<filename> (<short-hash>).md)')
					.setValue(this.plugin.settings.noteNamingStrategy)
					.onChange(async (value) => {
						this.plugin.settings.noteNamingStrategy = value as NoteNamingStrategy;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Scan subdirectories recursively')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.recursive).onChange(async (value) => {
					this.plugin.settings.recursive = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Include hidden files')
			.setDesc('Include files and folders whose names start with a dot (.).')
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.includeHiddenFiles).onChange(async (value) => {
					this.plugin.settings.includeHiddenFiles = value;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName('Ignore patterns')
			.setDesc('Comma-separated names or *.ext patterns to skip during discovery.')
			.addText((text) =>
				text
					.setPlaceholder('node_modules, .git, .DS_Store')
					.setValue(this.plugin.settings.ignorePatterns)
					.onChange(async (value) => {
						this.plugin.settings.ignorePatterns = value;
						await this.plugin.saveSettings();
					})
			);
	}
}
