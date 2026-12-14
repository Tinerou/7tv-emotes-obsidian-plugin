import { Editor, normalizePath, Notice, Plugin, requestUrl, TFile } from 'obsidian';
import { fetchEmotesForTwitchId } from './src/api';
import { DownloadProgressTracker } from './src/DownloadProgressTracker';
import {
	buildEmoteEditorExtension,
	EMOTE_PATTERN,
	extractEmoteName
} from './src/EmoteEditorExtension';
import { EmoteSuggest } from './src/EmoteSuggest';
import { PluginLogger } from './src/logger';
import { SettingsTab } from './src/SettingsTab';
import { SimpleConfirmationModal } from './src/SimpleConfirmationModal';
import { getBuiltInStreamers } from './src/streamers';
import {
	buildEmoteCacheFilename,
	buildEmoteCdnUrl,
	buildLegacyEmoteCacheFilename,
	createEmoteHtml,
	parseEmoteRef
} from './src/utils';
import {
	DEFAULT_SETTINGS,
	DISPLAY_SETTING_KEYS,
	EmoteResolution,
	LogLevel,
	SevenTVSettings
} from './src/types';

const EMOTE_HEIGHT_CSS_VAR = '--seven-tv-emote-height';
const BASELINE_FONT_SIZE_PX = 16;
const MAX_BAKED_HEIGHT_PX = 20;
const MAX_CONCURRENT_ON_DEMAND_DOWNLOADS = 4;
const LEGACY_PICTURE_PATTERN = /^<picture\b/;
const HEIGHT_ATTR_PATTERN = /\bheight="(\d+)"/;
/** Older versions copied the whole built-in streamer list into `data.json`. */
const LEGACY_STREAMER_LIST_KEY = 'builtInStreamers';

export default class SevenTVPlugin extends Plugin {
	settings: SevenTVSettings = DEFAULT_SETTINGS;

	private readonly CACHE_DIR = '_7tv-emotes-cache';
	private emoteSuggest!: EmoteSuggest;
	private logger!: PluginLogger;
	private downloadTracker!: DownloadProgressTracker;
	private activeDownloadPromise: Promise<void> | null = null;
	private preCacheComplete = false;
	private abortController: AbortController | null = null;
	private readonly stateListeners = new Set<() => void>();
	private startupRefreshInFlight = false;
	private readonly pendingTimeouts = new Set<number>();
	private readonly onDemandDownloads = new Set<string>();
	private emoteRequestId = 0;
	private loadedTwitchId: string | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.logger = new PluginLogger(() => this.settings.logLevel);
		this.downloadTracker = new DownloadProgressTracker(this, () => this.notifyStateChange());

		this.applyEmoteSize();
		// Notes can be open in popout windows, each with its own document, and
		// those are only all known once the workspace has been restored.
		this.app.workspace.onLayoutReady(() => this.applyEmoteSize());
		this.registerEvent(
			this.app.workspace.on('window-open', (_workspaceWindow, win) => {
				this.setEmoteSizeVariable(win.document);
			})
		);
		this.register(() => {
			for (const doc of this.getWindowDocuments()) {
				doc.body.style.removeProperty(EMOTE_HEIGHT_CSS_VAR);
			}
		});
		this.register(() => this.downloadTracker.cleanup());
		this.register(() => this.abortController?.abort());
		this.register(() => {
			for (const timeoutId of this.pendingTimeouts) {
				window.clearTimeout(timeoutId);
			}
			this.pendingTimeouts.clear();
		});

		await this.ensureCacheInitialized();

		this.emoteSuggest = new EmoteSuggest(this.app, this);
		this.registerEditorSuggest(this.emoteSuggest);
		this.registerEditorExtension(buildEmoteEditorExtension(this));
		this.registerMarkdownPostProcessor((el) => {
			if (el.matches('.seven-tv-emote')) {
				this.hydrateEmoteElement(el);
			}
			el.querySelectorAll<HTMLElement>('.seven-tv-emote').forEach((emoteEl) => {
				this.hydrateEmoteElement(emoteEl);
			});
		});

		const activeId = this.getActiveTwitchId();
		if (activeId) {
			void this.refreshEmotesOnStartup(activeId, true);
		}
		this.registerDomEvent(window, 'online', () => {
			const currentId = this.getActiveTwitchId();
			if (!currentId || this.getEmoteCount() > 0) {
				return;
			}
			void this.refreshEmotesOnStartup(currentId, false);
		});

		this.addCommand({
			id: 'cancel-pre-cache',
			name: 'Cancel active pre-cache download',
			checkCallback: (checking: boolean) => {
				const canCancel = this.isPreCaching() &&
					!!this.abortController &&
					!this.abortController.signal.aborted;

				if (checking) {
					return canCancel;
				}

				if (!canCancel) {
					new Notice('No active pre-cache to cancel');
					return false;
				}

				this.cancelPreCache();
				new Notice('Pre-cache cancelled');
				this.logMessage('Pre-cache cancelled via command', 'basic');
				return true;
			}
		});

		this.addCommand({
			id: 'repair-emote-markup',
			name: 'Repair emotes inserted by older versions',
			callback: () => {
				new SimpleConfirmationModal(
					this.app,
					'Rewrite emotes inserted by older versions in every note so they no longer ' +
						'depend on temporary cache links? Only emote markup is changed.',
					() => this.repairLegacyEmoteMarkup()
				).open();
			}
		});

		this.addSettingTab(new SettingsTab(this.app, this));
		this.logMessage('Plugin loaded successfully', 'basic');
	}

	onunload(): void {
		this.cancelPreCache();
		this.logMessage('Plugin unloaded', 'basic');
	}

	onStateChange(listener: () => void): () => void {
		this.stateListeners.add(listener);
		return () => this.stateListeners.delete(listener);
	}

	/** Built-in streamers as Twitch logins, ordered by display name. */
	getStreamerKeys(): readonly string[] {
		return getBuiltInStreamers().keys;
	}

	getStreamerDisplayMap(): ReadonlyMap<string, string> {
		return getBuiltInStreamers().displayNames;
	}

	getStreamerIdMap(): ReadonlyMap<string, string> {
		return getBuiltInStreamers().twitchIds;
	}

	getActiveTwitchId(): string | null {
		const manualId = this.settings.twitchUserId.trim();
		if (manualId) {
			return manualId;
		}
		if (!this.settings.selectedStreamerId) {
			return null;
		}
		return this.getStreamerIdMap().get(this.settings.selectedStreamerId) ?? null;
	}

	getCacheDir(): string {
		return this.CACHE_DIR;
	}

	getEmoteCount(): number {
		return this.emoteSuggest?.getEmoteCount() ?? 0;
	}

	getEmoteMap(): Map<string, string> {
		return this.emoteSuggest?.getEmoteMap() ?? new Map();
	}

	logMessage(message: string, level: LogLevel = 'basic'): void {
		this.logger?.log(message, level);
	}

	resetPreCacheStatus(): void {
		this.preCacheComplete = false;
		this.notifyStateChange();
	}

	isPreCacheComplete(): boolean {
		return this.preCacheComplete;
	}

	/**
	 * Loads a channel's emotes. Resolves `true` once they are the loaded set,
	 * and `false` if a newer request replaced this one before it finished, in
	 * which case nothing was changed. Rejects when the fetch fails.
	 *
	 * Requests can overlap (switching streamers quickly, typing an ID) and
	 * finish in any order, so only the most recent one may touch the emote map.
	 */
	async refreshEmotesForUser(twitchId: string): Promise<boolean> {
		const requestId = ++this.emoteRequestId;
		this.logMessage(`Fetching emotes for Twitch ID: ${twitchId}`, 'basic');

		let emoteMap: Map<string, string>;
		try {
			emoteMap = await fetchEmotesForTwitchId(twitchId, this.logger);
		} catch (error) {
			if (requestId !== this.emoteRequestId) {
				return false;
			}
			this.logger.error(`Failed to fetch 7TV emotes for ${twitchId}: ${String(error)}`);
			// A failed refresh of the channel that is already loaded keeps its
			// emotes usable. A failed switch must not leave the previous
			// channel's emotes showing under the new channel's name.
			if (this.loadedTwitchId !== twitchId) {
				this.emoteSuggest.updateEmoteMap(new Map());
				this.loadedTwitchId = null;
				this.preCacheComplete = false;
				this.notifyStateChange();
			}
			throw error;
		}

		if (requestId !== this.emoteRequestId) {
			this.logMessage(`Ignored emotes for ${twitchId}: a newer request replaced it`, 'verbose');
			return false;
		}

		this.emoteSuggest.updateEmoteMap(emoteMap);
		this.loadedTwitchId = twitchId;

		if (emoteMap.size === 0) {
			this.logger.warn(`No emotes found for user ${twitchId}`);
		} else {
			this.logMessage(`Loaded ${emoteMap.size} emotes`, 'basic');
		}

		this.preCacheComplete = false;
		this.notifyStateChange();
		return true;
	}

	async insertEmoteByStrategy(editor: Editor, name: string, id: string): Promise<void> {
		const resolution = this.settings.emoteResolution;
		editor.replaceSelection(createEmoteHtml(name, id, resolution, this.getEmoteHeightPx()));

		if (this.settings.cacheStrategy === 'on-demand' && !this.findCachedEmoteFile(id, resolution)) {
			this.queueOnDemandDownload(id, resolution);
		}
	}

	/**
	 * Points a rendered emote at the best available image. Notes only store
	 * the CDN URL, so the local cache file is resolved here, at render time,
	 * with the CDN as the fallback if the file cannot be loaded. Also repairs
	 * older `<picture>` markup in place by dropping its `<source>` elements,
	 * which may hold `app://` URLs from a previous Obsidian session.
	 */
	hydrateEmoteElement(root: HTMLElement): void {
		const img = root.querySelector('img');
		if (!img) {
			return;
		}

		const sources = Array.from(root.querySelectorAll('source'));
		const candidates = [img.getAttribute('src'), ...sources.map((s) => s.getAttribute('srcset'))]
			.filter((value): value is string => !!value)
			.join(' ');
		const ref = parseEmoteRef(candidates);
		if (!ref) {
			return;
		}

		for (const source of sources) {
			source.remove();
		}

		const cdnUrl = buildEmoteCdnUrl(ref.id, ref.resolution);
		if (this.settings.cacheStrategy === 'no-cache') {
			this.setImageSource(img, cdnUrl);
			return;
		}

		const cacheFile = this.findCachedEmoteFile(ref.id, ref.resolution);
		if (!cacheFile) {
			this.setImageSource(img, cdnUrl);
			this.queueOnDemandDownload(ref.id, ref.resolution);
			return;
		}

		img.addEventListener('error', () => this.setImageSource(img, cdnUrl), { once: true });
		this.setImageSource(img, this.app.vault.getResourcePath(cacheFile));
	}

	applyEmoteSize(): void {
		for (const doc of this.getWindowDocuments()) {
			this.setEmoteSizeVariable(doc);
		}
	}

	private setEmoteSizeVariable(doc: Document): void {
		doc.body.style.setProperty(EMOTE_HEIGHT_CSS_VAR, `${this.settings.emoteSize}em`);
	}

	/** The main window's document plus one per popout window that holds a view. */
	private getWindowDocuments(): Document[] {
		const docs = new Set<Document>([this.app.workspace.containerEl.ownerDocument]);
		this.app.workspace.iterateAllLeaves((leaf) => {
			docs.add(leaf.view.containerEl.ownerDocument);
		});
		return Array.from(docs);
	}

	private getEmoteHeightPx(): number {
		const raw = Math.round(this.settings.emoteSize * BASELINE_FONT_SIZE_PX);
		return Math.min(MAX_BAKED_HEIGHT_PX, Math.max(1, raw));
	}

	resetDisplaySettings(): void {
		const restoreDefault = <K extends keyof SevenTVSettings>(key: K): void => {
			this.settings[key] = DEFAULT_SETTINGS[key];
		};
		for (const key of DISPLAY_SETTING_KEYS) {
			restoreDefault(key);
		}
	}

	async ensureCacheInitialized(): Promise<void> {
		if (this.settings.cacheStrategy === 'no-cache') {
			return;
		}
		await this.initializeCache();
	}

	hasLoadedEmotes(): boolean {
		return this.getEmoteCount() > 0;
	}

	async triggerPreCache(): Promise<void> {
		const emoteMap = this.getEmoteMap();
		if (emoteMap.size === 0) {
			throw new Error('No emotes loaded to cache');
		}

		this.preCacheComplete = false;
		this.abortController = this.createAbortController();
		this.activeDownloadPromise = this.preCacheEmoteSet(emoteMap)
			.then(() => {
				this.preCacheComplete = true;
				this.logMessage('Pre-cache completed', 'basic');
			})
			.catch((error: unknown) => {
				if (error instanceof DOMException && error.name === 'AbortError') {
					this.logMessage('Pre-cache cancelled', 'basic');
					return;
				}
				this.logger.error(`Pre-cache failed: ${String(error)}`);
				throw error;
			})
			.finally(() => {
				this.activeDownloadPromise = null;
				this.abortController = null;
				this.notifyStateChange();
			});

		this.notifyStateChange();
	}

	cancelPreCache(): void {
		if (this.abortController && !this.abortController.signal.aborted) {
			this.abortController.abort();
		}
		this.abortController = null;
		this.downloadTracker.cancelFromCommand();
		this.activeDownloadPromise = null;
		this.notifyStateChange();
	}

	isPreCaching(): boolean {
		return this.activeDownloadPromise !== null;
	}

	async loadSettings(): Promise<void> {
		const stored: Record<string, unknown> = { ...((await this.loadData()) as object | null) };
		const hasLegacyStreamerList = LEGACY_STREAMER_LIST_KEY in stored;
		delete stored[LEGACY_STREAMER_LIST_KEY];

		this.settings = { ...DEFAULT_SETTINGS, ...(stored as Partial<SevenTVSettings>) };

		// The list now ships inside the plugin; drop the stale copy so it stops
		// bloating data.json and can never shadow an updated built-in list.
		if (hasLegacyStreamerList) {
			await this.saveData(this.settings);
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.notifyStateChange();
	}

	refreshEditorExtensions(): void {
		this.app.workspace.updateOptions();
	}

	private notifyStateChange(): void {
		for (const listener of this.stateListeners) {
			listener();
		}
	}

	private createAbortController(): AbortController {
		if (this.abortController) {
			this.abortController.abort();
		}
		this.abortController = new AbortController();
		return this.abortController;
	}

	private setImageSource(img: HTMLImageElement, url: string): void {
		if (img.getAttribute('src') !== url) {
			img.setAttribute('src', url);
		}
	}

	private findCachedEmoteFile(id: string, resolution: EmoteResolution): TFile | null {
		const file = this.app.vault.getFileByPath(
			normalizePath(`${this.CACHE_DIR}/${buildEmoteCacheFilename(id, resolution)}`)
		);
		if (file || resolution !== '1x') {
			return file;
		}
		return this.app.vault.getFileByPath(
			normalizePath(`${this.CACHE_DIR}/${buildLegacyEmoteCacheFilename(id)}`)
		);
	}

	/**
	 * Background-fills the cache for an emote that was just inserted or
	 * rendered from the CDN. Deduplicated and capped so opening a note full
	 * of uncached emotes cannot fire a burst of requests; anything skipped is
	 * picked up the next time it renders.
	 */
	private queueOnDemandDownload(id: string, resolution: EmoteResolution): void {
		const destPath = normalizePath(`${this.CACHE_DIR}/${buildEmoteCacheFilename(id, resolution)}`);
		if (
			this.onDemandDownloads.has(destPath) ||
			this.onDemandDownloads.size >= MAX_CONCURRENT_ON_DEMAND_DOWNLOADS
		) {
			return;
		}

		this.onDemandDownloads.add(destPath);
		void this.downloadToCache(id, buildEmoteCdnUrl(id, resolution), destPath)
			.catch((error: unknown) => {
				this.logger.warn(`On-demand cache download failed for ${id}: ${String(error)}`);
			})
			.finally(() => this.onDemandDownloads.delete(destPath));
	}

	/**
	 * Rewrites `<picture>` emotes written by older versions into the current
	 * markup. Those embedded an `app://` cache URL that stops resolving once
	 * Obsidian restarts, which breaks them anywhere the plugin is not
	 * rendering the emote itself.
	 */
	private async repairLegacyEmoteMarkup(): Promise<void> {
		let repairedEmotes = 0;
		let repairedFiles = 0;

		for (const file of this.app.vault.getMarkdownFiles()) {
			let repairedInFile = 0;
			try {
				await this.app.vault.process(file, (content) => {
					repairedInFile = 0;
					if (!content.includes('seven-tv-emote')) {
						return content;
					}
					return content.replace(EMOTE_PATTERN, (html: string) => {
						if (!LEGACY_PICTURE_PATTERN.test(html)) {
							return html;
						}
						const ref = parseEmoteRef(html);
						if (!ref) {
							return html;
						}
						const heightMatch = html.match(HEIGHT_ATTR_PATTERN);
						const heightPx = heightMatch ? Number(heightMatch[1]) : this.getEmoteHeightPx();
						repairedInFile++;
						return createEmoteHtml(extractEmoteName(html), ref.id, ref.resolution, heightPx);
					});
				});
			} catch (error) {
				this.logger.error(`Failed to repair emotes in ${file.path}: ${String(error)}`);
				continue;
			}
			if (repairedInFile > 0) {
				repairedEmotes += repairedInFile;
				repairedFiles++;
			}
		}

		this.logMessage(`Repaired ${repairedEmotes} emotes in ${repairedFiles} notes`, 'basic');
		new Notice(
			repairedEmotes > 0
				? `Repaired ${repairedEmotes} emotes in ${repairedFiles} notes`
				: 'No emotes needed repair'
		);
	}

	private async initializeCache(): Promise<void> {
		try {
			if (this.app.vault.getFolderByPath(this.CACHE_DIR)) {
				return;
			}
			await this.app.vault.createFolder(this.CACHE_DIR);
			this.logMessage(`Cache directory created: ${this.CACHE_DIR}`, 'verbose');
		} catch (error) {
			this.logger.error(`Cache initialization error: ${String(error)}`);
		}
	}

	private async preCacheEmoteSet(emoteMap: Map<string, string>): Promise<void> {
		const preCacheSignal = this.abortController?.signal;
		const emoteIds = Array.from(emoteMap.values());
		const totalEmotes = emoteIds.length;
		const estimatedTotalBytes = totalEmotes * 50 * 1024;
		const batchSize = 3;
		const totalBatches = Math.ceil(totalEmotes / batchSize);

		this.downloadTracker.start(totalEmotes, () => this.cancelPreCache());
		this.downloadTracker.setTotalBytes(estimatedTotalBytes);
		this.notifyStateChange();

		for (let batchIndex = 0; batchIndex < totalBatches; batchIndex++) {
			if (preCacheSignal?.aborted || this.downloadTracker.isCancelledRequested()) {
				throw new DOMException('Download cancelled', 'AbortError');
			}

			const start = batchIndex * batchSize;
			const end = Math.min(start + batchSize, totalEmotes);
			const batch = emoteIds.slice(start, end);

			this.downloadTracker.updateBatch(batchIndex + 1);
			const tasks = batch.map((id) =>
				this.ensureEmoteCached(id, preCacheSignal)
					.then((bytes) => this.downloadTracker.recordSuccess(bytes))
					.catch(() => this.downloadTracker.recordFailure())
			);

			await Promise.allSettled(tasks);

			await new Promise<void>((resolve) => {
				this.scheduleManagedTimeout(resolve, 50);
			});
		}

		if (!preCacheSignal?.aborted && !this.downloadTracker.isCancelledRequested()) {
			this.downloadTracker.complete();
		}
	}

	private async ensureEmoteCached(emoteId: string, signal?: AbortSignal): Promise<number> {
		const resolution = this.settings.emoteResolution;
		const cachePath = normalizePath(
			`${this.CACHE_DIR}/${buildEmoteCacheFilename(emoteId, resolution)}`
		);
		if (this.pathExists(cachePath)) {
			return 0;
		}

		const cdnUrl = buildEmoteCdnUrl(emoteId, resolution);
		return this.downloadToCache(emoteId, cdnUrl, cachePath, signal);
	}

	private async downloadToCache(
		emoteId: string,
		sourceUrl: string,
		destPath: string,
		signal?: AbortSignal
	): Promise<number> {
		if (signal?.aborted) {
			throw new DOMException('Download cancelled', 'AbortError');
		}
		const response = await requestUrl({ url: sourceUrl, throw: false });
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`HTTP ${response.status}`);
		}

		const arrayBuffer = response.arrayBuffer;
		await this.ensureCacheInitialized();
		const existingFile = this.app.vault.getFileByPath(destPath);
		if (existingFile) {
			await this.app.vault.modifyBinary(existingFile, arrayBuffer);
		} else {
			try {
				await this.app.vault.createBinary(destPath, arrayBuffer);
			} catch (error) {
				const racedFile = this.app.vault.getFileByPath(destPath);
				if (racedFile) {
					await this.app.vault.modifyBinary(racedFile, arrayBuffer);
				} else {
					throw error;
				}
			}
		}
		this.logMessage(`Cached emote ${emoteId}`, 'debug');
		return arrayBuffer.byteLength;
	}

	private pathExists(path: string): boolean {
		return this.app.vault.getAbstractFileByPath(path) !== null;
	}

	private scheduleManagedTimeout(callback: () => void, delayMs: number): number {
		const timeoutId = window.setTimeout(() => {
			this.pendingTimeouts.delete(timeoutId);
			callback();
		}, delayMs);
		this.pendingTimeouts.add(timeoutId);
		return timeoutId;
	}

	private async refreshEmotesOnStartup(twitchId: string, notifyIfOffline: boolean): Promise<void> {
		if (this.startupRefreshInFlight) {
			return;
		}

		if (typeof navigator !== 'undefined' && navigator.onLine === false) {
			if (notifyIfOffline) {
				new Notice('7TV Emotes is offline. Emotes were not refreshed. Cached emotes still work.');
			}
			this.logger.warn('Skipped startup emote refresh because app is offline');
			return;
		}

		this.startupRefreshInFlight = true;
		try {
			const applied = await this.refreshEmotesForUser(twitchId);
			if (applied && this.getEmoteCount() === 0) {
				new Notice('7TV Emotes could not load emotes on startup. Check your connection and reload emotes in settings.');
			}
		} catch (error) {
			this.logger.warn(`Startup emote refresh failed: ${String(error)}`);
			new Notice('7TV Emotes could not load emotes on startup. Check your connection and reload emotes in settings.');
		} finally {
			this.startupRefreshInFlight = false;
		}
	}
}
