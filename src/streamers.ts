import { streamers as bundledStreamers } from '../streamers.json';

const TWITCH_ID_PATTERN = /^\d+$/;

/**
 * One streamer as stored in `streamers.json`: `[displayName, twitchId]`, or
 * `[displayName, twitchId, login]` when the Twitch login is not simply the
 * display name in lower case (display names can be in any script).
 */
type StreamerEntry = readonly string[];

/**
 * The built-in streamer list, indexed for the settings UI. Obsidian only
 * installs `main.js`, `manifest.json` and `styles.css`, so the list has to be
 * compiled into the bundle: a separate `streamers.json` never reaches users.
 */
export interface StreamerDirectory {
	/** Twitch logins, ordered by display name. A login is a streamer's key. */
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

export function buildStreamerDirectory(entries: readonly StreamerEntry[]): StreamerDirectory {
	const displayNames = new Map<string, string>();
	const twitchIds = new Map<string, string>();

	for (const [displayName, twitchId, explicitLogin] of entries) {
		if (!displayName || !twitchId || !TWITCH_ID_PATTERN.test(twitchId)) {
			continue;
		}
		const login = explicitLogin || displayName.toLowerCase();
		if (displayNames.has(login)) {
			continue;
		}
		displayNames.set(login, displayName);
		twitchIds.set(login, twitchId);
	}

	const keys = Array.from(displayNames.keys()).sort((a, b) =>
		(displayNames.get(a) ?? a).localeCompare(displayNames.get(b) ?? b)
	);

	return { keys, displayNames, twitchIds };
}
