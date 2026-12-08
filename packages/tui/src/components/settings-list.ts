import { fuzzyFilter } from "../fuzzy.ts";
import { getKeybindings, getSelectPageIndex } from "../keybindings.ts";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../tui.ts";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "../utils.ts";
import { Input } from "./input.ts";

export interface SettingItem {
	/** Unique identifier for this setting */
	id: string;
	/** Display label (left side) */
	label: string;
	/** Optional description shown when selected */
	description?: string;
	/** Current value to display (right side) */
	currentValue: string;
	/** If provided, Enter/Space cycles through these values */
	values?: string[];
	/** If provided, Enter opens this submenu. Receives current value and done callback.
	 *  done() accepts an optional selectedValue and an optional navigateTo id to move the cursor after close. */
	submenu?: (
		currentValue: string,
		done: (selectedValue?: string, options?: { navigateTo?: string }) => void,
	) => Component;
	/** If provided, Enter/click invokes this action instead of cycling values or opening a submenu. */
	activate?: () => void;
	/** Non-selectable group header row (skipped by cursor and mouse; dropped when searching). */
	heading?: boolean;
}

export interface SettingsListTheme {
	label: (text: string, selected: boolean) => string;
	value: (text: string, selected: boolean) => string;
	description: (text: string) => string;
	cursor: string;
	hint: (text: string) => string;
}

export interface SettingsListOptions {
	enableSearch?: boolean;
	/** Extract the text matched by the search filter (defaults to the item label). */
	searchText?: (item: SettingItem) => string;
	/** Added to an item's search score (lower is better), see fuzzyFilter's getPenalty. */
	searchPenalty?: (item: SettingItem) => number;
	/** Custom hint line (defaults to the standard change/cancel hints). */
	hint?: string;
	/** Initial search query (requires enableSearch). */
	initialSearch?: string;
	/** Message shown when the item list is empty. */
	emptyMessage?: string;
	/** Message shown when the search filter matches nothing. */
	noMatchMessage?: string;
	/** Max width of the label column before values are aligned (default 36). */
	maxLabelWidth?: number;
}

export class SettingsList implements Component {
	readonly capturesViewportInput: boolean = true;
	private items: SettingItem[];
	private filteredItems: SettingItem[];
	private theme: SettingsListTheme;
	private selectedIndex = 0;
	private mousePressedIndex: number | undefined;
	private maxVisible: number;
	private onChange: (id: string, newValue: string) => void;
	private onCancel: () => void;
	private searchInput?: Input;
	private searchEnabled: boolean;
	private readonly options: SettingsListOptions;

	// Submenu state
	private submenuComponent: Component | null = null;
	private submenuItemIndex: number | null = null;
	private navigateAfterClose: string | null = null;

	constructor(
		items: SettingItem[],
		maxVisible: number,
		theme: SettingsListTheme,
		onChange: (id: string, newValue: string) => void,
		onCancel: () => void,
		options: SettingsListOptions = {},
	) {
		this.items = items;
		this.filteredItems = items;
		this.maxVisible = maxVisible;
		this.theme = theme;
		this.onChange = onChange;
		this.onCancel = onCancel;
		this.options = options;
		this.searchEnabled = options.enableSearch ?? false;
		if (this.searchEnabled) {
			this.searchInput = new Input();
			if (options.initialSearch) {
				this.searchInput.setValue(options.initialSearch);
				this.applyFilter(options.initialSearch);
			}
		}
	}

	/** Update an item's currentValue */
	updateValue(id: string, newValue: string): void {
		const item = this.items.find((i) => i.id === id);
		if (item) {
			item.currentValue = newValue;
		}
	}

	/** Replace the item list, reapplying the active search filter. */
	setItems(items: SettingItem[]): void {
		this.items = items;
		this.applyFilter(this.searchEnabled ? (this.searchInput?.getValue() ?? "") : "");
	}

	/** The search input when search is enabled, for focus/IME handling. */
	getSearchInput(): Input | undefined {
		return this.searchInput;
	}

	/** The currently selected item (respecting the active search filter). */
	getSelectedItem(): SettingItem | undefined {
		return this.getDisplayItems()[this.selectedIndex];
	}

	/** Move selection to the item with the given id (no-op if not found). */
	selectItem(id: string): void {
		const items = this.searchEnabled ? this.filteredItems : this.items;
		const index = items.findIndex((i) => i.id === id);
		if (index !== -1) {
			this.selectedIndex = index;
		}
	}

	/** Move selection to a clamped row index. */
	selectIndex(index: number): void {
		const items = this.getDisplayItems();
		this.selectedIndex = Math.max(0, Math.min(index, Math.max(0, items.length - 1)));
		if (items[this.selectedIndex]?.heading) this.moveSelection(1);
	}

	invalidate(): void {
		this.submenuComponent?.invalidate?.();
	}

	render(width: number): readonly string[] {
		// If submenu is active, render it instead
		if (this.submenuComponent) {
			return this.submenuComponent.render(width);
		}

		return this.renderMainList(width);
	}

	private renderMainList(width: number): string[] {
		const lines: string[] = [];

		if (this.searchEnabled && this.searchInput) {
			lines.push(...this.searchInput.render(width));
			lines.push("");
		}

		if (this.items.length === 0) {
			lines.push(this.theme.hint(`  ${this.options.emptyMessage ?? "No settings available"}`));
			if (this.searchEnabled) {
				this.addHintLine(lines, width);
			}
			return lines;
		}

		const displayItems = this.getDisplayItems();
		if (displayItems.length === 0) {
			const noMatch = this.theme.hint(`  ${this.options.noMatchMessage ?? "No matching settings"}`);
			lines.push(truncateToWidth(noMatch, width));
			this.addHintLine(lines, width);
			return lines;
		}

		// Calculate visible range with scrolling
		const { startIndex, endIndex } = this.getVisibleRange(displayItems);

		// Calculate max label width for alignment (headings are not label rows)
		const maxLabelWidth = Math.min(
			this.options.maxLabelWidth ?? 36,
			Math.max(...this.items.filter((item) => !item.heading).map((item) => visibleWidth(item.label)), 1),
		);

		// Render visible items
		for (let i = startIndex; i < endIndex; i++) {
			const item = displayItems[i];
			if (!item) continue;

			if (item.heading) {
				lines.push(truncateToWidth(this.theme.hint(`  ${item.label}`), width));
				continue;
			}

			const isSelected = i === this.selectedIndex;
			const prefix = isSelected ? this.theme.cursor : "  ";
			const prefixWidth = visibleWidth(prefix);

			// Pad label to align values
			const labelPadded = item.label + " ".repeat(Math.max(0, maxLabelWidth - visibleWidth(item.label)));
			const labelText = this.theme.label(labelPadded, isSelected);

			// Calculate space for value
			const separator = "  ";
			const usedWidth = prefixWidth + maxLabelWidth + visibleWidth(separator);
			const valueMaxWidth = width - usedWidth - 2;

			const valueText = this.theme.value(truncateToWidth(item.currentValue, valueMaxWidth, ""), isSelected);

			lines.push(truncateToWidth(prefix + labelText + separator + valueText, width));
		}

		// Add scroll indicator if needed
		if (startIndex > 0 || endIndex < displayItems.length) {
			const scrollText = `  (${this.selectedIndex + 1}/${displayItems.length})`;
			lines.push(this.theme.hint(truncateToWidth(scrollText, width - 2, "")));
		}

		// Add description for selected item
		const selectedItem = displayItems[this.selectedIndex];
		if (selectedItem?.description) {
			lines.push("");
			const wrappedDesc = wrapTextWithAnsi(selectedItem.description, width - 4);
			for (const line of wrappedDesc) {
				lines.push(this.theme.description(`  ${line}`));
			}
		}

		// Add hint
		this.addHintLine(lines, width);

		return lines;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (this.submenuComponent) {
			const result = this.submenuComponent.handleMouse?.(event);
			return result ? { ...result, focus: true } : undefined;
		}

		if (this.searchEnabled && this.searchInput) {
			if (event.y === 0) {
				const result = this.searchInput.handleMouse?.(event);
				return result ? { ...result, focus: true } : undefined;
			}
			if (event.y === 1) return undefined;
		}

		const displayItems = this.getDisplayItems();
		if (displayItems.length === 0) return undefined;
		if (event.type === "wheel" && event.wheelDelta) {
			const delta = event.wheelDelta < 0 ? -1 : 1;
			const previousIndex = this.selectedIndex;
			this.moveSelection(delta);
			return { handled: true, render: this.selectedIndex !== previousIndex };
		}
		// Hover must not change selection: the visible range is centered on it.
		if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return undefined;

		const rowOffset = this.searchEnabled ? 2 : 0;
		const { startIndex, endIndex } = this.getVisibleRange(displayItems);
		const itemIndex = startIndex + event.y - rowOffset;
		if (itemIndex < startIndex || itemIndex >= endIndex) return undefined;
		if (event.type === "press") {
			if (displayItems[itemIndex]?.heading) return { handled: true, focus: true };
			this.mousePressedIndex = itemIndex;
			this.selectedIndex = itemIndex;
			return { handled: true, focus: true };
		}
		if (event.type === "click") {
			if (displayItems[itemIndex]?.heading) return { handled: true };
			this.selectedIndex = this.mousePressedIndex ?? itemIndex;
			this.mousePressedIndex = undefined;
			this.activateItem();
			return { handled: true };
		}
		return undefined;
	}

	handleInput(data: string): void {
		// If submenu is active, delegate all input to it
		// The submenu's onCancel (triggered by escape) will call done() which closes it
		if (this.submenuComponent) {
			this.submenuComponent.handleInput?.(data);
			return;
		}

		// Main list input handling
		const kb = getKeybindings();
		const displayItems = this.getDisplayItems();
		const pageIndex = getSelectPageIndex(kb, data, this.selectedIndex, displayItems.length, this.maxVisible);
		if (kb.matches(data, "tui.select.up")) {
			if (displayItems.length === 0) return;
			this.moveSelection(-1);
		} else if (kb.matches(data, "tui.select.down")) {
			if (displayItems.length === 0) return;
			this.moveSelection(1);
		} else if (pageIndex !== undefined) {
			if (displayItems.length === 0) return;
			this.selectedIndex = pageIndex;
			// hummin overlay: headings are not selectable.
			if (displayItems[this.selectedIndex]?.heading) this.moveSelection(1);
		} else if (
			kb.matches(data, "tui.select.confirm") ||
			(data === " " && (!this.searchEnabled || this.searchInput?.getValue().length === 0))
		) {
			this.activateItem();
		} else if (kb.matches(data, "tui.select.cancel")) {
			this.onCancel();
		} else if (this.searchEnabled && this.searchInput) {
			// Cursor keys leave the query as it is and must not move the selection.
			const previousQuery = this.searchInput.getValue();
			this.searchInput.handleInput(data);
			const query = this.searchInput.getValue();
			if (query !== previousQuery) this.applyFilter(query);
		}
	}

	private getDisplayItems(): SettingItem[] {
		return this.searchEnabled ? this.filteredItems : this.items;
	}

	private getVisibleRange(displayItems: readonly SettingItem[]): { startIndex: number; endIndex: number } {
		const startIndex = Math.max(
			0,
			Math.min(this.selectedIndex - Math.floor(this.maxVisible / 2), displayItems.length - this.maxVisible),
		);
		return { startIndex, endIndex: Math.min(startIndex + this.maxVisible, displayItems.length) };
	}

	/** Move selection by delta, skipping heading rows and wrapping around. */
	private moveSelection(delta: number): void {
		const items = this.getDisplayItems();
		if (items.length === 0) return;
		let index = this.selectedIndex;
		for (let step = 0; step < items.length; step++) {
			index = (index + delta + items.length) % items.length;
			if (!items[index]?.heading) break;
		}
		this.selectedIndex = index;
	}

	private activateItem(): void {
		const item = this.getDisplayItems()[this.selectedIndex];
		if (!item || item.heading) return;

		if (item.activate) {
			item.activate();
		} else if (item.submenu) {
			// Open submenu, passing current value so it can pre-select correctly
			this.submenuItemIndex = this.selectedIndex;
			this.submenuComponent = item.submenu(
				item.currentValue,
				(selectedValue?: string, options?: { navigateTo?: string }) => {
					if (selectedValue !== undefined) {
						item.currentValue = selectedValue;
						this.onChange(item.id, selectedValue);
					}
					if (options?.navigateTo) {
						this.navigateAfterClose = options.navigateTo;
					}
					this.closeSubmenu();
				},
			);
		} else if (item.values && item.values.length > 0) {
			// Cycle through values
			const currentIndex = item.values.indexOf(item.currentValue);
			const nextIndex = (currentIndex + 1) % item.values.length;
			const newValue = item.values[nextIndex];
			item.currentValue = newValue;
			this.onChange(item.id, newValue);
		}
	}

	private closeSubmenu(): void {
		this.submenuComponent = null;
		if (this.navigateAfterClose !== null) {
			const id = this.navigateAfterClose;
			this.navigateAfterClose = null;
			this.submenuItemIndex = null;
			this.selectItem(id);
			// Open the target item's submenu automatically
			this.activateItem();
		} else if (this.submenuItemIndex !== null) {
			// Restore selection to the item that opened the submenu
			this.selectedIndex = this.submenuItemIndex;
			this.submenuItemIndex = null;
		}
	}

	private applyFilter(query: string): void {
		const textFn = this.options.searchText ?? ((item: SettingItem) => item.label);
		const filtered = fuzzyFilter(this.items, query, textFn, this.options.searchPenalty);
		// Group headers only make sense in the unfiltered list.
		this.filteredItems = query ? filtered.filter((item) => !item.heading) : filtered;
		this.selectedIndex = 0;
		if (this.filteredItems[0]?.heading) this.moveSelection(1);
	}

	private addHintLine(lines: string[], width: number): void {
		if (this.options.hint) {
			lines.push("");
			lines.push(truncateToWidth(this.theme.hint(`  ${this.options.hint}`), width));
			return;
		}
		const kb = getKeybindings();
		const confirm = [...kb.getKeys("tui.select.confirm"), "space"].join("/");
		const keysHint = `${confirm} to change · ${kb.getKeys("tui.select.cancel").join("/")} to cancel`;
		lines.push("");
		lines.push(
			truncateToWidth(
				this.theme.hint(this.searchEnabled ? `  Type to search · ${keysHint}` : `  ${keysHint}`),
				width,
			),
		);
	}
}
