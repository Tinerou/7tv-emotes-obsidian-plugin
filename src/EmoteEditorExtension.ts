import {
	Decoration,
	DecorationSet,
	EditorView,
	PluginValue,
	ViewPlugin,
	ViewUpdate,
	WidgetType
} from '@codemirror/view';
import {
	Extension,
	RangeSet,
	RangeSetBuilder,
	RangeValue
} from '@codemirror/state';
import { editorLivePreviewField } from 'obsidian';
import type SevenTVPlugin from '../index';
import { buildEmoteCdnUrl, EmoteRef, parseEmoteRef } from './utils';

export const EMOTE_PATTERN = /<(picture|span)\b[^>]*\bclass="seven-tv-emote"[^>]*>[\s\S]*?<\/\1>/g;
const TITLE_ATTR_PATTERN = /\btitle="([^"]*)"/;
const ALT_ATTR_PATTERN = /\balt="([^"]*)"/;
const EMOTE_SELECTOR = '.seven-tv-emote';

interface EmoteRange {
	from: number;
	to: number;
	name: string;
	ref: EmoteRef;
}

class AtomicRangeValue extends RangeValue {}
const ATOMIC_VALUE = new AtomicRangeValue();

/**
 * Draws an emote from its id, resolution and name only. The markup in the
 * note is never inserted into the page: it is whatever the note's author
 * typed, and HTML such as an `onerror` attribute would run as code. Obsidian
 * sanitizes the inline HTML it renders itself; this widget has to be just as
 * careful, so it builds its own elements with the DOM API.
 */
class EmoteImageWidget extends WidgetType {
	constructor(
		private readonly name: string,
		private readonly ref: EmoteRef,
		private readonly hydrate: (root: HTMLElement) => void
	) {
		super();
	}

	eq(other: WidgetType): boolean {
		return (
			other instanceof EmoteImageWidget &&
			other.name === this.name &&
			other.ref.id === this.ref.id &&
			other.ref.resolution === this.ref.resolution
		);
	}

	toDOM(): HTMLElement {
		const root = createSpan({
			cls: 'seven-tv-emote',
			attr: { title: `:${this.name}:` }
		});
		root.createEl('img', {
			cls: 'seven-tv-inline-emote',
			attr: {
				src: buildEmoteCdnUrl(this.ref.id, this.ref.resolution),
				alt: this.name,
				loading: 'lazy',
				decoding: 'async'
			}
		});
		this.hydrate(root);
		return root;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

class EmoteTextWidget extends WidgetType {
	constructor(private readonly name: string) {
		super();
	}

	eq(other: WidgetType): boolean {
		return other instanceof EmoteTextWidget && other.name === this.name;
	}

	toDOM(): HTMLElement {
		return createSpan({ text: `:${this.name}:` });
	}

	ignoreEvent(): boolean {
		return false;
	}
}

function decodeAttr(value: string): string {
	return value
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

export function extractEmoteName(html: string): string {
	const titleMatch = html.match(TITLE_ATTR_PATTERN);
	if (titleMatch) {
		const stripped = decodeAttr(titleMatch[1]).replace(/^:|:$/g, '');
		if (stripped.length > 0) {
			return stripped;
		}
	}
	const altMatch = html.match(ALT_ATTR_PATTERN);
	if (altMatch) {
		const stripped = decodeAttr(altMatch[1]).replace(/^:|:$/g, '');
		if (stripped.length > 0) {
			return stripped;
		}
	}
	return 'emote';
}

function findEmoteRanges(view: EditorView): EmoteRange[] {
	const ranges: EmoteRange[] = [];
	const doc = view.state.doc;
	for (const { from, to } of view.visibleRanges) {
		const text = doc.sliceString(from, to);
		EMOTE_PATTERN.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = EMOTE_PATTERN.exec(text)) !== null) {
			const html = match[0];
			// Markup without a recognisable 7TV emote is left to Obsidian,
			// which renders it like any other inline HTML.
			const ref = parseEmoteRef(html);
			if (!ref) {
				continue;
			}
			const start = from + match.index;
			const end = start + html.length;
			ranges.push({ from: start, to: end, name: extractEmoteName(html), ref });
		}
	}
	return ranges;
}

function buildDecorationSet(
	view: EditorView,
	ranges: EmoteRange[],
	hydrate: (root: HTMLElement) => void
): DecorationSet {
	if (ranges.length === 0) {
		return Decoration.none;
	}
	const sel = view.state.selection.main;
	const builder = new RangeSetBuilder<Decoration>();
	for (const range of ranges) {
		const focused = sel.from <= range.to && sel.to >= range.from;
		const widget = focused
			? new EmoteTextWidget(range.name)
			: new EmoteImageWidget(range.name, range.ref, hydrate);
		builder.add(range.from, range.to, Decoration.replace({ widget, inclusive: false }));
	}
	return builder.finish();
}

export function buildEmoteEditorExtension(plugin: SevenTVPlugin): Extension {
	const hydrate = (root: HTMLElement): void => plugin.hydrateEmoteElement(root);

	class EmoteViewPlugin implements PluginValue {
		decorations: DecorationSet = Decoration.none;
		ranges: EmoteRange[] = [];

		constructor(view: EditorView) {
			this.rebuild(view);
		}

		update(update: ViewUpdate): void {
			if (update.docChanged || update.viewportChanged || update.selectionSet) {
				this.rebuild(update.view);
			}
		}

		private rebuild(view: EditorView): void {
			if (!plugin.settings.compactEditorDisplay || !view.state.field(editorLivePreviewField)) {
				this.ranges = [];
				this.decorations = Decoration.none;
				return;
			}
			this.ranges = findEmoteRanges(view);
			this.decorations = buildDecorationSet(view, this.ranges, hydrate);
		}
	}

	const viewPlugin = ViewPlugin.fromClass(EmoteViewPlugin, {
		decorations: (instance) => instance.decorations
	});

	/**
	 * In Live Preview, Obsidian renders inline HTML with its own widget
	 * whenever the cursor is not touching it, and `visibleRanges` leaves out
	 * anything another decoration has replaced. So the emotes on screen are
	 * mostly Obsidian's rendering, not `EmoteImageWidget`, and would always
	 * load from the CDN. Watch the editor for rendered emotes instead and
	 * point each one at the cache, whichever widget produced it.
	 */
	class RenderedEmoteHydrator implements PluginValue {
		private readonly observer: MutationObserver;

		constructor(view: EditorView) {
			this.observer = new MutationObserver((records) => {
				for (const record of records) {
					record.addedNodes.forEach((node) => {
						if (node.nodeType === Node.ELEMENT_NODE) {
							this.hydrateWithin(node as HTMLElement);
						}
					});
				}
			});
			this.observer.observe(view.contentDOM, { childList: true, subtree: true });
			this.hydrateWithin(view.contentDOM);
		}

		destroy(): void {
			this.observer.disconnect();
		}

		private hydrateWithin(root: HTMLElement): void {
			const enclosing = root.closest<HTMLElement>(EMOTE_SELECTOR);
			if (enclosing) {
				hydrate(enclosing);
			}
			root.querySelectorAll<HTMLElement>(EMOTE_SELECTOR).forEach(hydrate);
		}
	}

	const atomicRanges = EditorView.atomicRanges.of((view) => {
		const instance = view.plugin(viewPlugin);
		if (!instance || instance.ranges.length === 0) {
			return RangeSet.empty;
		}
		const builder = new RangeSetBuilder<AtomicRangeValue>();
		for (const range of instance.ranges) {
			builder.add(range.from, range.to, ATOMIC_VALUE);
		}
		return builder.finish();
	});

	return [viewPlugin, atomicRanges, ViewPlugin.fromClass(RenderedEmoteHydrator)];
}
