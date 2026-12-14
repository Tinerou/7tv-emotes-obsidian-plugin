import { App, Modal, Setting } from 'obsidian';

export class SimpleConfirmationModal extends Modal {
	constructor(
		app: App,
		private readonly message: string,
		private readonly onConfirm: () => Promise<void> | void,
		private readonly onCancel?: () => void
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('seven-tv-confirm-modal');

		const messageContainer = contentEl.createDiv({ cls: 'seven-tv-modal-message-container' });
		this.renderMessage(messageContainer, this.message);

		const actionSetting = new Setting(contentEl).setClass('seven-tv-modal-actions');
		actionSetting.addButton((button) => {
			button
				.setButtonText('Yes')
				.setCta()
				.onClick(() => {
					this.close();
					void this.onConfirm();
				});
		});
		actionSetting.addButton((button) => {
			button
				.setButtonText('No')
				.setWarning()
				.onClick(() => {
					this.close();
					this.onCancel?.();
				});
			window.requestAnimationFrame(() => button.buttonEl.focus());
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** Blank lines separate paragraphs; a paragraph with `•` lines becomes a list. */
	private renderMessage(container: HTMLElement, message: string): void {
		for (const paragraph of message.split('\n\n')) {
			if (paragraph.includes('•')) {
				const list = container.createEl('ul', { cls: 'seven-tv-modal-bullet-list' });
				for (const line of paragraph.split('\n').filter((entry) => entry.trim())) {
					const text = line.includes('•')
						? line.substring(line.indexOf('•') + 1).trim()
						: line.trim();
					list.createEl('li', { text });
				}
				continue;
			}

			const p = container.createEl('p', { cls: 'seven-tv-modal-paragraph' });
			const lines = paragraph.split('\n');
			lines.forEach((line, index) => {
				p.appendText(line);
				if (index < lines.length - 1) {
					p.createEl('br');
				}
			});
		}
	}
}
