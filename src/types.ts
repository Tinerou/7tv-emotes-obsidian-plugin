export type CacheStrategy = 'on-demand' | 'no-cache';
export type LogLevel = 'none' | 'basic' | 'verbose' | 'debug';
export type EmoteResolution = '1x' | '2x' | '3x' | '4x';

export const EMOTE_SIZE_MIN = 0.8;
export const EMOTE_SIZE_MAX = 3.0;
export const EMOTE_SIZE_STEP = 0.1;

export interface StreamerDefinition {
	displayName: string;
	twitchId: string;
	internalKey: string;
}

export interface SevenTVSettings {
	twitchUserId: string;
	selectedStreamerId: string;
	cacheStrategy: CacheStrategy;
	logLevel: LogLevel;
	builtInStreamers: StreamerDefinition[];
	compactEditorDisplay: boolean;
	emoteSize: number;
	emoteResolution: EmoteResolution;
}

export const DEFAULT_SETTINGS: SevenTVSettings = {
	twitchUserId: '',
	selectedStreamerId: '',
	cacheStrategy: 'on-demand',
	logLevel: 'none',
	builtInStreamers: [],
	compactEditorDisplay: true,
	emoteSize: 1.5,
	emoteResolution: '1x'
};

export const DISPLAY_SETTING_KEYS: readonly (keyof SevenTVSettings)[] = [
	'emoteSize',
	'emoteResolution',
	'cacheStrategy',
	'logLevel',
	'compactEditorDisplay'
];
