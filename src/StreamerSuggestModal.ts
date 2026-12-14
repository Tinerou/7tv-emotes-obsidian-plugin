import { App, FuzzyMatch, FuzzySuggestModal } from 'obsidian';
import type SevenTVPlugin from '../index';

export class StreamerSuggestModal extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private readonly plugin: SevenTVPlugin,
		private readonly onChoose: (streamerKey: string) => void
	) {
		super(app);
		this.setPlaceholder('Search for streamers...');
		this.limit = 999;
	}

	getItems(): string[] {
		return [...this.plugin.getStreamerKeys()];
	}

	/**
	 * What the search matches against. A streamer whose display name is not
	 * just their login (for example a name in Korean or Japanese) can also be
	 * found by typing the login.
	 */
	getItemText(item: string): string {
		const displayName = this.plugin.getStreamerDisplayMap().get(item) ?? item;
		return this.hasDistinctLogin(item, displayName) ? `${displayName} ${item}` : displayName;
	}

	onChooseItem(item: string): void {
		this.onChoose(item);
	}

	renderSuggestion(fuzzyMatch: FuzzyMatch<string>, el: HTMLElement): void {
		const item = fuzzyMatch.item;
		const displayName = this.plugin.getStreamerDisplayMap().get(item) ?? item;
		const twitchId = this.plugin.getStreamerIdMap().get(item) ?? 'Unknown ID';

		const container = el.createDiv({ cls: 'seven-tv-streamer-suggestion-container' });
		const info = container.createDiv({ cls: 'seven-tv-streamer-info-section' });

		info.createDiv({
			cls: 'seven-tv-streamer-suggestion-name',
			text: displayName
		});
		info.createDiv({
			cls: 'seven-tv-streamer-suggestion-id',
			text: this.hasDistinctLogin(item, displayName)
				? `${item} · Twitch ID: ${twitchId}`
				: `Twitch ID: ${twitchId}`
		});

		if (this.plugin.settings.selectedStreamerId === item) {
			container.createDiv({
				cls: 'seven-tv-streamer-selected-indicator',
				text: '✓ Selected'
			});
		}
	}

	/** Items are Twitch logins; most display names are the login in mixed case. */
	private hasDistinctLogin(login: string, displayName: string): boolean {
		return displayName.toLowerCase() !== login;
	}
}
