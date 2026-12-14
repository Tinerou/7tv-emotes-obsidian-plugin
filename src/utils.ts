import type { EmoteResolution } from './types';

export interface EmoteRef {
	id: string;
	resolution: EmoteResolution;
}

const CDN_URL_PATTERN = /cdn\.7tv\.app\/emote\/([0-9A-Za-z]+)\/([1-4]x)\.webp/;
const CACHE_FILE_PATTERN = /_7tv-emotes-cache\/([0-9A-Za-z]+)(?:-([1-4]x))?\.webp/;

export function formatBytes(bytes: number): string {
	if (bytes === 0) {
		return '0 Bytes';
	}
	const unit = 1024;
	const sizes = ['Bytes', 'KB', 'MB', 'GB'];
	const index = Math.floor(Math.log(bytes) / Math.log(unit));
	return `${parseFloat((bytes / Math.pow(unit, index)).toFixed(2))} ${sizes[index]}`;
}

export function buildEmoteCdnUrl(id: string, resolution: EmoteResolution): string {
	return `https://cdn.7tv.app/emote/${encodeURIComponent(id)}/${resolution}.webp`;
}

export function buildEmoteCacheFilename(id: string, resolution: EmoteResolution): string {
	return `${id}-${resolution}.webp`;
}

/**
 * Legacy cache files (written before resolution was configurable) are named
 * `{id}.webp` and always hold the 1x image.
 */
export function buildLegacyEmoteCacheFilename(id: string): string {
	return `${id}.webp`;
}

/**
 * Recovers the emote id and resolution from emote markup or a URL. Prefers
 * the CDN URL; falls back to a cache-file path, which is all that older
 * `<picture>` markup with session-bound `app://` URLs may carry.
 */
export function parseEmoteRef(text: string): EmoteRef | null {
	const cdnMatch = text.match(CDN_URL_PATTERN);
	if (cdnMatch) {
		return { id: cdnMatch[1], resolution: cdnMatch[2] as EmoteResolution };
	}
	const cacheMatch = text.match(CACHE_FILE_PATTERN);
	if (cacheMatch) {
		return { id: cacheMatch[1], resolution: (cacheMatch[2] ?? '1x') as EmoteResolution };
	}
	return null;
}

/**
 * The one emote markup shape written into notes, for every cache strategy.
 * It only ever references the CDN: local cache files are swapped in at
 * render time, because Obsidian resource URLs (`app://{random}/...`) are
 * only valid for the session that produced them.
 */
export function createEmoteHtml(
	name: string,
	id: string,
	resolution: EmoteResolution,
	heightPx: number
): string {
	const safeName = escapeHtmlAttribute(name);
	const emoteUrl = buildEmoteCdnUrl(id, resolution);
	return `<span class="seven-tv-emote" title=":${safeName}:"><img class="seven-tv-inline-emote" loading="lazy" decoding="async" height="${heightPx}" src="${escapeHtmlAttribute(emoteUrl)}" alt="${safeName}"></span>`;
}

function escapeHtmlAttribute(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}
