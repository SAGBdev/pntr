<script lang="ts">
	import type { LoadedFolder, ParsedPointer, SavedFolderEntry } from '#lib';
	import BrandLogotype from './BrandLogotype.svelte';
	import FolderControl from './FolderControl.svelte';
	import IndexInspectorPopover from './IndexInspectorPopover.svelte';

	type IndexState = 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index' | 'loaded';
	type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';

	interface Props {
		appState: IndexState;
		semanticState: SemanticState;
		folder: LoadedFolder | null;
		parsedPointer: ParsedPointer | null;
		savedFolder: SavedFolderEntry | null;
		supportsDirectoryPicker: boolean;
		canReloadFolder: boolean;
		isReopeningFolder: boolean;
		isReloadingFolder: boolean;
		isLoadingFolder?: boolean;
		folderError: string | null;
		uiNotice: string | null;
		theme: 'dark' | 'light';
		updateAvailable: boolean;
		indexCommand: string;
		commandCopied: boolean;
		fileInputEl?: HTMLInputElement | null;
		onOpenPicker: () => void;
		onReopenSaved: () => void;
		onReloadFolder: () => void;
		onForgetSaved: () => void;
		onFileInputChange: (event: Event) => void;
		onToggleTheme: () => void;
		onApplyUpdate: () => void;
		onDismissNotice: () => void;
		onCopyCommand: () => void;
	}

	let {
		appState,
		semanticState,
		folder,
		parsedPointer,
		savedFolder,
		supportsDirectoryPicker,
		canReloadFolder,
		isReopeningFolder,
		isReloadingFolder,
		isLoadingFolder = false,
		folderError,
		uiNotice,
		theme,
		updateAvailable,
		indexCommand,
		commandCopied,
		fileInputEl = $bindable(null),
		onOpenPicker,
		onReopenSaved,
		onReloadFolder,
		onForgetSaved,
		onFileInputChange,
		onToggleTheme,
		onApplyUpdate,
		onDismissNotice,
		onCopyCommand
	}: Props = $props();

	const inspectorId = 'pntr-index-inspector';

	let inspectorOpen = $state(false);
	let triggerEl = $state<HTMLButtonElement | null>(null);
	let inspectorAnchorEl = $state<HTMLDivElement | null>(null);

	const dotState = $derived.by<'ready' | 'empty' | 'missing' | 'warming' | 'warn' | 'error'>(() => {
		if (appState === 'empty') return 'empty';
		if (appState === 'missing-index') return 'missing';
		if (appState === 'schema-mismatch') return 'warn';
		if (appState === 'invalid-index') return 'error';
		if (isReloadingFolder || isLoadingFolder || semanticState === 'warming-up') return 'warming';
		return 'ready';
	});

	const stateDescription = $derived.by(() => {
		if (dotState === 'empty') return 'no folder loaded';
		if (dotState === 'missing') return 'missing .pntr index';
		if (dotState === 'warn') return 'schema mismatch';
		if (dotState === 'error') return 'invalid or corrupt .pntr index';
		if (dotState === 'warming') return 'warming up index';
		return 'index loaded';
	});

	const triggerLabel = $derived(`pntr — ${stateDescription}, open index details`);

	function closeInspector(restoreFocus = false): void {
		if (!inspectorOpen) return;
		inspectorOpen = false;
		if (restoreFocus) {
			triggerEl?.focus();
		}
	}

	function toggleInspector(): void {
		if (inspectorOpen) {
			closeInspector(false);
		} else {
			inspectorOpen = true;
		}
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && inspectorOpen) {
			event.preventDefault();
			closeInspector(true);
		}
	}

	function handleWindowPointerDown(event: PointerEvent): void {
		if (!inspectorOpen || !inspectorAnchorEl) return;
		if (event.target instanceof Node && !inspectorAnchorEl.contains(event.target)) {
			closeInspector(false);
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeydown} onpointerdown={handleWindowPointerDown} />

<header class="header-bar">
	<menu class="header-actions" aria-label="Folder controls">
		<li>
			<FolderControl
				{folder}
				{savedFolder}
				{supportsDirectoryPicker}
				{canReloadFolder}
				{isReopeningFolder}
				{isReloadingFolder}
				{isLoadingFolder}
				bind:fileInputEl
				{onOpenPicker}
				{onReopenSaved}
				{onReloadFolder}
				{onForgetSaved}
				{onFileInputChange}
			/>
		</li>

		{#if updateAvailable}
			<li class="update-pill" role="status">
				<span class="mono">Update available</span>
				<button type="button" class="btn btn-accent btn-sm" onclick={onApplyUpdate}>Reload</button>
			</li>
		{/if}
	</menu>

	<div class="brand-cluster">
		{#if !folder}
			<p class="tagline">Local-first PDF search for university folders</p>
		{/if}

		<button
			type="button"
			class="icon-btn"
			aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
			aria-pressed={theme === 'light'}
			title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
			onclick={onToggleTheme}
		>
			{#if theme === 'dark'}
				<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
					<circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.4" />
					<path
						d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"
						fill="none"
						stroke="currentColor"
						stroke-width="1.4"
						stroke-linecap="round"
					/>
				</svg>
			{:else}
				<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
					<path
						d="M12.7 10.2A5.5 5.5 0 0 1 5.8 3.3a5.5 5.5 0 1 0 6.9 6.9Z"
						fill="none"
						stroke="currentColor"
						stroke-width="1.4"
						stroke-linejoin="round"
					/>
				</svg>
			{/if}
		</button>

		<span class="cluster-divider" aria-hidden="true"></span>

		<div class="inspector-anchor" bind:this={inspectorAnchorEl}>
			<h1 class="brand-logo">
				<button
					bind:this={triggerEl}
					type="button"
					class="brand-trigger"
					aria-haspopup="dialog"
					aria-expanded={inspectorOpen}
					aria-controls={inspectorOpen ? inspectorId : undefined}
					aria-label={triggerLabel}
					title={`pntr — ${stateDescription}`}
					onclick={toggleInspector}
				>
					<span class="sr-only">pntr</span>
					<BrandLogotype {dotState} />
				</button>
			</h1>

			{#if inspectorOpen}
				<IndexInspectorPopover
					id={inspectorId}
					{appState}
					{folder}
					{parsedPointer}
					{indexCommand}
					{commandCopied}
					{onCopyCommand}
					onClose={() => closeInspector(true)}
				/>
			{/if}
		</div>
	</div>

	{#if folderError}
		<p class="alert-banner header-error" role="alert">{folderError}</p>
	{/if}

	{#if uiNotice}
		<div class="alert-banner header-notice" data-tone="warn" role="status" aria-live="polite">
			<p>{uiNotice}</p>
			<button type="button" class="btn btn-ghost btn-sm" onclick={onDismissNotice}>Dismiss</button>
		</div>
	{/if}
</header>

<style>
	.header-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-4);
		padding-inline: var(--space-1);
		min-block-size: 2.5rem;
	}

	.header-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
		min-inline-size: 0;
	}

	.header-actions li {
		display: inline-flex;
		align-items: center;
		min-inline-size: 0;
	}

	.brand-cluster {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-inline-size: 0;
		flex-shrink: 0;
	}

	.tagline {
		color: var(--fg-muted);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		margin-inline-end: var(--space-2);
		display: none;
	}

	.cluster-divider {
		inline-size: 1px;
		block-size: var(--space-4);
		background-color: var(--border-strong);
		flex-shrink: 0;
	}

	.icon-btn {
		display: inline-grid;
		place-items: center;
		min-inline-size: var(--control-sm);
		min-block-size: var(--control-sm);
		padding: 0;
		border: 1px solid transparent;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--fg-muted);
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			border-color var(--dur-fast) var(--ease-snappy),
			color var(--dur-fast) var(--ease-snappy);
	}

	.icon-btn:hover {
		background-color: var(--surface);
		border-color: var(--border-strong);
		color: var(--fg);
	}

	.icon-btn:active {
		transform: translateY(1px);
	}

	.inspector-anchor {
		position: relative;
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}

	.brand-logo {
		display: inline-flex;
		align-items: center;
		margin: 0;
		line-height: 1;
	}

	.brand-trigger {
		display: inline-flex;
		align-items: center;
		min-block-size: var(--control-sm);
		padding-block: var(--space-1);
		padding-inline: var(--space-1-5);
		border: 1px solid transparent;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--fg);
		line-height: 1;
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			border-color var(--dur-fast) var(--ease-snappy);
	}

	.brand-trigger:hover {
		background-color: var(--surface);
		border-color: var(--border-strong);
	}

	.brand-trigger[aria-expanded='true'] {
		background-color: var(--surface);
		border-color: var(--border-strong);
	}

	.brand-trigger:focus-visible {
		outline: 2px solid var(--focus-ring);
		outline-offset: 2px;
	}

	.header-error,
	.header-notice {
		flex-basis: 100%;
	}

	.update-pill {
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--fg-muted);
		padding-inline-start: var(--space-2);
		border-inline-start: 1px solid var(--border);
	}

	@media (min-width: 48rem) {
		.tagline {
			display: block;
		}
	}
</style>
