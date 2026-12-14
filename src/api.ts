import { requestUrl } from 'obsidian';
import { PluginLogger } from './logger';

const REQUEST_TIMEOUT_MS = 15000;

/**
 * Fetches a channel's emotes as a name -> emote id map. Rejects when the
 * request fails or the channel has no 7TV emote set, so that callers can tell
 * a failure apart from a set that really is empty.
 */
export async function fetchEmotesForTwitchId(
	twitchId: string,
	logger: PluginLogger
): Promise<Map<string, string>> {
	logger.log(`Fetching 7TV emotes for Twitch ID: ${twitchId}`, 'debug');

	const userData = await fetchJsonWithTimeout(
		`https://7tv.io/v3/users/twitch/${encodeURIComponent(twitchId)}`,
		REQUEST_TIMEOUT_MS
	);

	// The user response normally carries the whole active set, which can be a
	// few megabytes. Use it and skip downloading the same set a second time.
	const activeSet = isRecord(userData) ? userData.emote_set : null;
	if (isRecord(activeSet) && Array.isArray(activeSet.emotes)) {
		const emoteMap = readEmotes(activeSet.emotes);
		logger.log(`Mapped ${emoteMap.size} emotes from the user response`, 'debug');
		return emoteMap;
	}

	const emoteSetId = readEmoteSetId(userData);
	if (!emoteSetId) {
		throw new Error('No emote set found');
	}

	logger.log(`Found emote set ID: ${emoteSetId}`, 'debug');

	const setData = await fetchJsonWithTimeout(
		`https://7tv.io/v3/emote-sets/${encodeURIComponent(emoteSetId)}`,
		REQUEST_TIMEOUT_MS
	);

	const emoteMap = isRecord(setData) && Array.isArray(setData.emotes)
		? readEmotes(setData.emotes)
		: new Map<string, string>();
	logger.log(`Mapped ${emoteMap.size} emotes`, 'debug');
	return emoteMap;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function readId(value: unknown): string | null {
	return isRecord(value) && typeof value.id === 'string' && value.id ? value.id : null;
}

/** The active set is `emote_set`; older accounts may only list `emote_sets`. */
function readEmoteSetId(userData: unknown): string | null {
	if (!isRecord(userData)) {
		return null;
	}
	const activeSetId = readId(userData.emote_set);
	if (activeSetId) {
		return activeSetId;
	}
	const sets: unknown = userData.emote_sets;
	return Array.isArray(sets) ? readId(sets[0]) : null;
}

function readEmotes(emotes: unknown[]): Map<string, string> {
	const emoteMap = new Map<string, string>();
	for (const emote of emotes) {
		if (!isRecord(emote)) {
			continue;
		}
		const { name, id } = emote;
		if (typeof name === 'string' && name && typeof id === 'string' && id) {
			emoteMap.set(name, id);
		}
	}
	return emoteMap;
}

async function fetchJsonWithTimeout(url: string, timeoutMs: number): Promise<unknown> {
	let timeoutId: number | null = null;
	const timeoutPromise = new Promise<never>((_, reject) => {
		timeoutId = window.setTimeout(
			() => reject(new Error(`Request timed out after ${timeoutMs}ms`)),
			timeoutMs
		);
	});

	try {
		const response = await Promise.race([
			requestUrl({ url, throw: false }),
			timeoutPromise
		]);
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`HTTP ${response.status}`);
		}
		return response.json as unknown;
	} finally {
		if (timeoutId !== null) {
			window.clearTimeout(timeoutId);
		}
	}
}
