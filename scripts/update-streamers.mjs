#!/usr/bin/env node
/**
 * Regenerates streamers.json, the built-in streamer list that is compiled
 * into the plugin.
 *
 *   npm run update-streamers
 *   npm run update-streamers -- --pages 60
 *
 * 1. Candidates: the most popular Twitch channels, read from twitchtracker.com
 *    ranking pages (50 channels a page), plus any logins listed in
 *    scripts/streamers-extra.txt.
 * 2. Twitch logins are turned into numeric Twitch IDs, 50 at a time, with the
 *    api.ivr.fi community API.
 * 3. For every ID, ask 7TV how many emotes the channel's active set has.
 *    Channels that are not on 7TV, or have no emotes, are left out: the
 *    plugin could not load anything for them.
 *
 * If step 2 cannot resolve a login, or is unavailable, 7TV's own search is
 * used for it instead. That works but is limited to 100 lookups a minute.
 *
 * Options:
 *   --pages <n>        pages to read per ranking (default 40)
 *   --rankings <a,b>   twitchtracker rankings to read
 *                      (default most-followers,ranking)
 *   --force            write the file even if the new list is much smaller
 *   --dry-run          do everything except write the file
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_FILE = path.join(ROOT, 'streamers.json');
const EXTRA_FILE = path.join(ROOT, 'scripts', 'streamers-extra.txt');

// Both sites are free community services. Identify the script honestly and
// keep the request rate low.
const USER_AGENT = 'streamer-list-generator/1.0';
const RANKING_PAGE_DELAY_MS = 2500;
const ID_LOOKUP_BATCH_SIZE = 50;
const ID_LOOKUP_DELAY_MS = 500;
const SEVENTV_BATCH_SIZE = 25;
const SEVENTV_BATCH_DELAY_MS = 250;
// 7TV allows 100 searches a minute: 10 every 7 seconds stays under that.
const SEVENTV_SEARCH_BATCH_SIZE = 10;
const SEVENTV_SEARCH_DELAY_MS = 7000;
const SEVENTV_RESULTS_PER_SEARCH = 8;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5000;
/** Refuse to replace the list with one less than this fraction of its size. */
const MIN_SIZE_RATIO = 0.5;

/** What the ID lookup accepts. One login outside it fails the whole batch. */
const LOOKUP_LOGIN_PATTERN = /^[a-z0-9][a-z0-9_]{0,24}$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
	const options = {
		pages: 40,
		rankings: ['most-followers', 'ranking'],
		force: false,
		dryRun: false
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--pages') {
			options.pages = Number(argv[++i]);
		} else if (arg === '--rankings') {
			options.rankings = String(argv[++i]).split(',').map((name) => name.trim()).filter(Boolean);
		} else if (arg === '--force') {
			options.force = true;
		} else if (arg === '--dry-run') {
			options.dryRun = true;
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}
	if (!Number.isInteger(options.pages) || options.pages < 1) {
		throw new Error('--pages must be a whole number of 1 or more');
	}
	if (options.rankings.some((name) => !/^[a-z-]+$/.test(name))) {
		throw new Error('--rankings must be a comma-separated list such as most-followers,ranking');
	}
	return options;
}

/** A request the server understood and refused: retrying it will not help. */
class RejectedRequestError extends Error {}

async function request(url, init, describe) {
	let lastError;
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		let response;
		try {
			response = await fetch(url, {
				...init,
				headers: { 'User-Agent': USER_AGENT, ...init?.headers }
			});
		} catch (error) {
			lastError = error;
		}
		if (response?.ok) {
			return await response.text();
		}
		if (response) {
			lastError = new Error(`HTTP ${response.status}`);
			if (response.status >= 400 && response.status < 500 && response.status !== 429) {
				throw new RejectedRequestError(`${describe} was rejected: HTTP ${response.status}`);
			}
		}
		if (attempt < MAX_ATTEMPTS) {
			console.warn(`  ${describe} failed (${lastError.message}), retrying...`);
			await sleep(RETRY_DELAY_MS * attempt);
		}
	}
	throw new Error(`${describe} failed after ${MAX_ATTEMPTS} attempts: ${lastError.message}`);
}

function decodeHtml(text) {
	return text
		.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
		.replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

/**
 * Each row links the channel as `<td><a href="/login">Display name</a></td>`.
 * The login is what identifies the channel; display names can be in any
 * script and cannot be looked up.
 */
function parseRankingPage(html) {
	const rows = [];
	const pattern = /<td><a href="\/([A-Za-z0-9_]+)"[^>]*>([^<]*)<\/a><\/td>/g;
	for (const match of html.matchAll(pattern)) {
		rows.push({ login: match[1].toLowerCase(), displayName: decodeHtml(match[2]).trim() });
	}
	return rows;
}

async function collectCandidates(options) {
	/** @type {Map<string, string>} login -> display name */
	const candidates = new Map();

	for (const ranking of options.rankings) {
		console.log(`Reading twitchtracker "${ranking}" (${options.pages} pages)`);
		for (let page = 1; page <= options.pages; page++) {
			const html = await request(
				`https://twitchtracker.com/channels/${ranking}?page=${page}`,
				undefined,
				`${ranking} page ${page}`
			);
			const rows = parseRankingPage(html);
			if (rows.length === 0) {
				if (page === 1) {
					throw new Error(
						`No channels found on the first "${ranking}" page. The page layout may have ` +
						'changed, or the request was blocked.'
					);
				}
				console.log(`  page ${page} is empty, end of ranking`);
				break;
			}
			for (const row of rows) {
				if (!candidates.has(row.login)) {
					candidates.set(row.login, row.displayName);
				}
			}
			if (page % 10 === 0 || page === options.pages) {
				console.log(`  page ${page}: ${candidates.size} channels so far`);
			}
			await sleep(RANKING_PAGE_DELAY_MS);
		}
	}
	return candidates;
}

async function readExtraLogins() {
	let text;
	try {
		text = await readFile(EXTRA_FILE, 'utf8');
	} catch {
		return [];
	}
	return text
		.split('\n')
		.map((line) => line.replace(/#.*/, '').trim().toLowerCase())
		.filter((line) => /^[a-z0-9_]+$/.test(line));
}

/**
 * Twitch login -> numeric ID and current display name, in bulk. A login that
 * is missing from the result (renamed, deleted, or the service is down) is
 * handled by the 7TV search fallback.
 */
async function resolveTwitchIds(allLogins) {
	const logins = allLogins.filter((login) => LOOKUP_LOGIN_PATTERN.test(login));
	console.log(`Resolving ${logins.length} Twitch logins to IDs`);
	/** @type {Map<string, {twitchId: string, displayName: string}>} */
	const resolved = new Map();
	for (let i = 0; i < logins.length; i += ID_LOOKUP_BATCH_SIZE) {
		const batch = logins.slice(i, i + ID_LOOKUP_BATCH_SIZE);
		let users;
		try {
			users = JSON.parse(
				await request(
					`https://api.ivr.fi/v2/twitch/user?login=${batch.join(',')}`,
					undefined,
					'Twitch ID lookup'
				)
			);
		} catch (error) {
			if (error instanceof RejectedRequestError) {
				console.warn(`  ${error.message}. These ${batch.length} logins will use 7TV search.`);
				continue;
			}
			console.warn(`  ${error.message}. The remaining logins will use 7TV search.`);
			break;
		}
		for (const user of Array.isArray(users) ? users : []) {
			if (user?.login && /^\d+$/.test(String(user.id))) {
				resolved.set(String(user.login).toLowerCase(), {
					twitchId: String(user.id),
					displayName: String(user.displayName ?? '')
				});
			}
		}
		await sleep(ID_LOOKUP_DELAY_MS);
	}
	console.log(`  ${resolved.size}/${logins.length} resolved`);
	return resolved;
}

async function query7tv(query, variables) {
	const text = await request(
		'https://7tv.io/v4/gql',
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ query, variables })
		},
		'7TV lookup'
	);
	const body = JSON.parse(text);
	if (!body.data?.users || body.errors) {
		throw new Error(`7TV lookup failed: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
	}
	return body.data.users;
}

const emoteCount = (user) => user?.style?.activeEmoteSet?.emotes?.totalCount ?? 0;

/** Twitch ID -> emotes in the channel's active 7TV set. Absent: not on 7TV. */
async function lookupEmoteCounts(twitchIds) {
	console.log(`Checking ${twitchIds.length} channels on 7TV`);
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (let i = 0; i < twitchIds.length; i += SEVENTV_BATCH_SIZE) {
		const batch = twitchIds.slice(i, i + SEVENTV_BATCH_SIZE);
		const query =
			`query(${batch.map((_, n) => `$id${n}: String!`).join(', ')}) { users { ` +
			batch
				.map(
					(_, n) =>
						`u${n}: userByConnection(platform: TWITCH, platformId: $id${n}) ` +
						'{ style { activeEmoteSet { emotes { totalCount } } } }'
				)
				.join(' ') +
			' } }';
		const users = await query7tv(query, Object.fromEntries(batch.map((id, n) => [`id${n}`, id])));
		batch.forEach((id, n) => {
			if (users[`u${n}`]) {
				counts.set(id, emoteCount(users[`u${n}`]));
			}
		});
		const done = Math.min(i + SEVENTV_BATCH_SIZE, twitchIds.length);
		if (done % 500 === 0 || done === twitchIds.length) {
			console.log(`  ${done}/${twitchIds.length} checked, ${counts.size} are on 7TV`);
		}
		await sleep(SEVENTV_BATCH_DELAY_MS);
	}
	return counts;
}

/**
 * Fallback: find Twitch logins through 7TV's own search. Search is fuzzy, so
 * only a result whose Twitch connection has exactly this login is accepted.
 */
async function searchOn7tv(logins) {
	/** @type {Map<string, {twitchId: string, displayName: string, emotes: number}>} */
	const found = new Map();
	if (logins.length === 0) {
		return found;
	}
	const minutes = Math.ceil((logins.length / SEVENTV_SEARCH_BATCH_SIZE) * (SEVENTV_SEARCH_DELAY_MS / 60000));
	console.log(`Searching 7TV for ${logins.length} logins without an ID (about ${minutes} min)`);

	for (let i = 0; i < logins.length; i += SEVENTV_SEARCH_BATCH_SIZE) {
		const batch = logins.slice(i, i + SEVENTV_SEARCH_BATCH_SIZE);
		const query =
			`query(${batch.map((_, n) => `$q${n}: String!`).join(', ')}) { users { ` +
			batch
				.map(
					(_, n) =>
						`s${n}: search(query: $q${n}, page: 1, perPage: ${SEVENTV_RESULTS_PER_SEARCH}) { items { ` +
						'connections { platform platformId platformUsername platformDisplayName } ' +
						'style { activeEmoteSet { emotes { totalCount } } } } }'
				)
				.join(' ') +
			' } }';
		const users = await query7tv(query, Object.fromEntries(batch.map((login, n) => [`q${n}`, login])));
		batch.forEach((login, n) => {
			for (const user of users[`s${n}`]?.items ?? []) {
				const twitch = (user.connections ?? []).find(
					(connection) =>
						connection.platform === 'TWITCH' &&
						String(connection.platformUsername).toLowerCase() === login
				);
				if (twitch) {
					found.set(login, {
						twitchId: String(twitch.platformId),
						displayName: String(twitch.platformDisplayName ?? ''),
						emotes: emoteCount(user)
					});
					return;
				}
			}
		});
		if (i + SEVENTV_SEARCH_BATCH_SIZE < logins.length) {
			await sleep(SEVENTV_SEARCH_DELAY_MS);
		}
	}
	console.log(`  ${found.size}/${logins.length} found`);
	return found;
}

/** login -> { twitchId, displayName, emotes } for every login that is on 7TV. */
async function lookupOn7tv(logins) {
	const resolved = await resolveTwitchIds(logins);
	const counts = await lookupEmoteCounts([...new Set([...resolved.values()].map((user) => user.twitchId))]);

	const found = new Map();
	for (const [login, user] of resolved) {
		if (counts.has(user.twitchId)) {
			found.set(login, { ...user, emotes: counts.get(user.twitchId) });
		}
	}
	for (const [login, info] of await searchOn7tv(logins.filter((login) => !resolved.has(login)))) {
		found.set(login, info);
	}
	return found;
}

/**
 * One entry per streamer: [displayName, twitchId] when the login is just the
 * display name in lower case (the usual case), otherwise
 * [displayName, twitchId, login]. Kept this compact because the whole list
 * ships inside main.js.
 */
function buildEntries(candidates, extraLogins, found) {
	const byTwitchId = new Map();
	const skipped = { notOn7tv: 0, noEmotes: 0 };

	for (const login of [...candidates.keys(), ...extraLogins]) {
		const info = found.get(login);
		if (!info || !/^\d+$/.test(info.twitchId)) {
			skipped.notOn7tv++;
			continue;
		}
		if (info.emotes === 0) {
			skipped.noEmotes++;
			continue;
		}
		if (byTwitchId.has(info.twitchId)) {
			continue;
		}
		// Prefer the name Twitch reports now over the one in the ranking table.
		const displayName = info.displayName || candidates.get(login) || login;
		byTwitchId.set(info.twitchId, { login, displayName, twitchId: info.twitchId });
	}

	const entries = [...byTwitchId.values()]
		.sort((a, b) => (a.login < b.login ? -1 : a.login > b.login ? 1 : 0))
		.map(({ login, displayName, twitchId }) =>
			displayName.toLowerCase() === login ? [displayName, twitchId] : [displayName, twitchId, login]
		);
	return { entries, skipped };
}

/** Twitch IDs in the current file, whichever format it is in. */
async function readExistingIds() {
	try {
		const data = JSON.parse(await readFile(OUTPUT_FILE, 'utf8'));
		return new Set(
			(data.streamers ?? []).map((entry) => (Array.isArray(entry) ? entry[1] : entry.twitchId))
		);
	} catch {
		return new Set();
	}
}

function serialize(entries, options) {
	const header = {
		generatedAt: new Date().toISOString().slice(0, 10),
		sources: [
			...options.rankings.map((name) => `twitchtracker.com/channels/${name} (${options.pages} pages)`),
			'scripts/streamers-extra.txt',
			'api.ivr.fi (Twitch IDs)',
			'7tv.io (has emotes)'
		],
		format: '[displayName, twitchId] or [displayName, twitchId, login]',
		count: entries.length
	};
	const headerLines = JSON.stringify(header, null, '\t').slice(0, -2);
	const rows = entries.map((entry) => `\t\t${JSON.stringify(entry)}`).join(',\n');
	return `${headerLines},\n\t"streamers": [\n${rows}\n\t]\n}\n`;
}

async function main() {
	const options = parseArgs(process.argv.slice(2));

	const candidates = await collectCandidates(options);
	const extraLogins = (await readExtraLogins()).filter((login) => !candidates.has(login));
	if (extraLogins.length > 0) {
		console.log(`Adding ${extraLogins.length} logins from scripts/streamers-extra.txt`);
	}

	const found = await lookupOn7tv([...candidates.keys(), ...extraLogins]);
	const { entries, skipped } = buildEntries(candidates, extraLogins, found);

	const existingIds = await readExistingIds();
	const newIds = new Set(entries.map((entry) => entry[1]));
	const added = [...newIds].filter((id) => !existingIds.has(id)).length;
	const removed = [...existingIds].filter((id) => !newIds.has(id)).length;

	console.log('');
	console.log(`Candidates checked:        ${candidates.size + extraLogins.length}`);
	console.log(`Not found on 7TV:          ${skipped.notOn7tv}`);
	console.log(`On 7TV but no emotes:      ${skipped.noEmotes}`);
	console.log(`Streamers in the new list: ${entries.length}`);
	console.log(`Compared with current file: +${added} new, -${removed} dropped (was ${existingIds.size})`);

	if (options.dryRun) {
		console.log('Dry run: streamers.json was not changed.');
		return;
	}
	if (!options.force && existingIds.size > 0 && entries.length < existingIds.size * MIN_SIZE_RATIO) {
		throw new Error(
			`The new list is less than ${MIN_SIZE_RATIO * 100}% of the current one, which usually means ` +
			'a source failed. Nothing was written. Use --force if this is expected.'
		);
	}

	await writeFile(OUTPUT_FILE, serialize(entries, options));
	console.log(`Wrote ${path.relative(ROOT, OUTPUT_FILE)}. Run "npm run build" to compile it into main.js.`);
}

main().catch((error) => {
	console.error(`\nFailed: ${error.message}`);
	process.exitCode = 1;
});
