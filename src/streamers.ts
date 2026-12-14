import { streamers as bundledStreamers } from '../streamers.json';
import type { StreamerDefinition } from './types';

const TWITCH_ID_PATTERN = /^\d+$/;

/**
 * The built-in streamer list, indexed for the settings UI. Obsidian only
 * installs `main.js`, `manifest.json` and `styles.css`, so the list has to be
 * compiled into the bundle: a separate `streamers.json` never reaches users.
 */
export interface StreamerDirectory {
	/** Internal keys, ordered by display name. */
	keys: readonly string[];
	displayNames: ReadonlyMap<string, string>;
	twitchIds: ReadonlyMap<string, string>;
}

let cachedDirectory: StreamerDirectory | null = null;

/**
 * Built on first use, not at plugin load, so startup does not pay for sorting
 * a list that is only needed once the settings tab is opened.
 */
export function getBuiltInStreamers(): StreamerDirectory {
	cachedDirectory ??= buildStreamerDirectory(bundledStreamers);
	return cachedDirectory;
}

export function buildStreamerDirectory(entries: readonly StreamerDefinition[]): StreamerDirectory {
	const displayNames = new Map<string, string>();
	const twitchIds = new Map<string, string>();

	for (const entry of entries) {
		const { displayName, twitchId, internalKey } = entry;
		if (!displayName || !internalKey || !TWITCH_ID_PATTERN.test(twitchId)) {
			continue;
		}
		if (displayNames.has(internalKey)) {
			continue;
		}
		displayNames.set(internalKey, displayName);
		twitchIds.set(internalKey, twitchId);
	}

	const keys = Array.from(displayNames.keys()).sort((a, b) =>
		(displayNames.get(a) ?? a).localeCompare(displayNames.get(b) ?? b)
	);

	return { keys, displayNames, twitchIds };
}
