import { requestUrl } from 'obsidian';
import { PluginLogger } from './logger';

const REQUEST_TIMEOUT_MS = 6000;

export async function fetchEmotesForTwitchId(
	twitchId: string,
	logger: PluginLogger
): Promise<Map<string, string>> {
	let emoteMap = new Map<string, string>();

	try {
		logger.log(`Fetching 7TV emotes for Twitch ID: ${twitchId}`, 'debug');

		const userData = await fetchJsonWithTimeout(
			`https://7tv.io/v3/users/twitch/${encodeURIComponent(twitchId)}`,
			REQUEST_TIMEOUT_MS
		);

		const emoteSetId = readEmoteSetId(userData);
		if (!emoteSetId) {
			throw new Error('No emote set found');
		}

		logger.log(`Found emote set ID: ${emoteSetId}`, 'debug');

		const setData = await fetchJsonWithTimeout(
			`https://7tv.io/v3/emote-sets/${encodeURIComponent(emoteSetId)}`,
			REQUEST_TIMEOUT_MS
		);

		if (isRecord(setData) && Array.isArray(setData.emotes)) {
			emoteMap = readEmotes(setData.emotes);
			logger.log(`Mapped ${emoteMap.size} emotes`, 'debug');
		}
	} catch (error) {
		logger.error(`Failed to fetch 7TV emotes: ${String(error)}`);
	}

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
