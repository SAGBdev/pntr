<script lang="ts">
	import type { LoadedFolder, SavedFolderEntry } from '#lib';
	import FolderControl from './FolderControl.svelte';

	interface Props {
		folder: LoadedFolder | null;
		savedFolder: SavedFolderEntry | null;
		supportsDirectoryPicker: boolean;
		canReloadFolder: boolean;
		isReopeningFolder: boolean;
		isReloadingFolder: boolean;
		folderError: string | null;
		uiNotice: string | null;
		theme: 'dark' | 'light';
		updateAvailable: boolean;
		fileInputEl?: HTMLInputElement | null;
		onOpenPicker: () => void;
		onReopenSaved: () => void;
		onReloadFolder: () => void;
		onForgetSaved: () => void;
		onFileInputChange: (event: Event) => void;
		onToggleTheme: () => void;
		onApplyUpdate: () => void;
		onDismissNotice: () => void;
	}

	let {
		folder,
		savedFolder,
		supportsDirectoryPicker,
		canReloadFolder,
		isReopeningFolder,
		isReloadingFolder,
		folderError,
		uiNotice,
		theme,
		updateAvailable,
		fileInputEl = $bindable(null),
		onOpenPicker,
		onReopenSaved,
		onReloadFolder,
		onForgetSaved,
		onFileInputChange,
		onToggleTheme,
		onApplyUpdate,
		onDismissNotice
	}: Props = $props();
</script>

<header class="header-bar">
	<menu class="header-actions" aria-label="Folder and appearance controls">
		<li>
			<FolderControl
				{folder}
				{savedFolder}
				{supportsDirectoryPicker}
				{canReloadFolder}
				{isReopeningFolder}
				{isReloadingFolder}
				bind:fileInputEl
				{onOpenPicker}
				{onReopenSaved}
				{onReloadFolder}
				{onForgetSaved}
				{onFileInputChange}
			/>
		</li>

		<li>
			<button
				type="button"
				class="theme-switch"
				role="switch"
				aria-checked={theme === 'dark'}
				aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
				title={theme === 'dark' ? 'Dark theme (click for light)' : 'Light theme (click for dark)'}
				onclick={onToggleTheme}
			>
				<span class="theme-switch-label mono">{theme === 'dark' ? 'Dark' : 'Light'}</span>
				<span class="switch-track" aria-hidden="true">
					<span class="switch-thumb"></span>
				</span>
			</button>
		</li>

		{#if updateAvailable}
			<li class="update-pill" role="status">
				<span class="mono">Update available</span>
				<button type="button" class="btn btn-accent btn-sm" onclick={onApplyUpdate}>Reload</button>
			</li>
		{/if}
	</menu>

	<div class="brand">
		{#if !folder}
			<p class="tagline">Local-first PDF search for university folders</p>
		{/if}
		<h1>pntr</h1>
		<svg class="brand-mark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
			<path
				d="M12 3L21 12L12 21L3 12L12 3Z"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linejoin="round"
			/>
			<circle cx="12" cy="12" r="2.75" fill="currentColor" />
		</svg>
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

	.brand {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		min-inline-size: 0;
	}

	.brand-mark {
		color: var(--accent);
		flex-shrink: 0;
	}

	h1 {
		font-size: 1.0625rem;
		font-weight: 700;
		letter-spacing: -0.02em;
	}

	.tagline {
		color: var(--fg-muted);
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		display: none;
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

	.theme-switch {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding-block: 0.2rem;
		padding-inline: 0.45rem 0.2rem;
		border: 0;
		border-radius: var(--radius-pill);
		background: transparent;
		color: var(--fg-muted);
		min-block-size: 1.875rem;
		transition: color var(--dur-fast) var(--ease-snappy);
	}

	.theme-switch:hover {
		color: var(--fg);
	}

	.theme-switch-label {
		font-size: var(--text-xs);
	}

	.switch-track {
		display: inline-flex;
		align-items: center;
		inline-size: 2.375rem;
		block-size: 1.375rem;
		padding: 0.1875rem;
		border-radius: var(--radius-pill);
		background-color: var(--switch-track);
		transition: background-color var(--dur-fast) var(--ease-snappy);
	}

	.theme-switch[aria-checked='true'] .switch-track {
		background-color: var(--accent-strong);
	}

	.switch-thumb {
		display: block;
		inline-size: 1rem;
		block-size: 1rem;
		border-radius: var(--radius-pill);
		background-color: var(--switch-thumb);
		transform: translateX(0);
		transition: transform var(--dur-fast) var(--ease-snappy);
	}

	.theme-switch[aria-checked='true'] .switch-thumb {
		transform: translateX(1rem);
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
