<script lang="ts">
	import type { LoadedFolder, SavedFolderEntry } from '#lib';

	interface Props {
		folder: LoadedFolder | null;
		savedFolder: SavedFolderEntry | null;
		supportsDirectoryPicker: boolean;
		canReloadFolder: boolean;
		isReopeningFolder: boolean;
		isReloadingFolder: boolean;
		isLoadingFolder?: boolean;
		fileInputEl?: HTMLInputElement | null;
		onOpenPicker: () => void;
		onReopenSaved: () => void;
		onReloadFolder: () => void;
		onForgetSaved: () => void;
		onFileInputChange: (event: Event) => void;
	}

	let {
		folder,
		savedFolder,
		supportsDirectoryPicker,
		canReloadFolder,
		isReopeningFolder,
		isReloadingFolder,
		isLoadingFolder = false,
		fileInputEl = $bindable(null),
		onOpenPicker,
		onReopenSaved,
		onReloadFolder,
		onForgetSaved,
		onFileInputChange
	}: Props = $props();

	const webkitDirAttrs = { webkitdirectory: '' } as Record<string, string>;
	const folderLabel = $derived(folder?.name || '(selected folder)');
</script>

{#snippet folderTriggerContent()}
	<svg class="folder-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
		<path
			d="M1.75 3.25h4.1l1.4 1.5h7a.75.75 0 0 1 .75.75v6.75a.75.75 0 0 1-.75.75H1.75a.75.75 0 0 1-.75-.75V4a.75.75 0 0 1 .75-.75Z"
			fill="none"
			stroke="currentColor"
			stroke-width="1.35"
			stroke-linejoin="round"
		/>
	</svg>
	<span class="folder-name mono">{folderLabel}</span>
	<span class="folder-sep" aria-hidden="true"></span>
	<span class="folder-action mono">Change</span>
{/snippet}

<div class="folder-control">
	{#if folder}
		{#if supportsDirectoryPicker}
			<button
				type="button"
				class="folder-trigger"
				disabled={isLoadingFolder}
				title={`Current folder: ${folderLabel} — click to change folder`}
				onclick={onOpenPicker}
			>
				{@render folderTriggerContent()}
			</button>
			{#if canReloadFolder}
				<button
					type="button"
					class="btn btn-sm"
					disabled={isReloadingFolder || isLoadingFolder}
					title="Re-read .pntr and refresh folder drift"
					onclick={onReloadFolder}
				>
					{isReloadingFolder ? 'Reloading…' : 'Reload'}
				</button>
			{/if}
		{:else}
			<label
				for="folder-input"
				class="folder-trigger"
				title={`Current folder: ${folderLabel} — click to change folder`}
			>
				{@render folderTriggerContent()}
			</label>
		{/if}
	{:else if supportsDirectoryPicker}
		{#if savedFolder}
			<button
				type="button"
				class="btn btn-accent btn-sm"
				disabled={isReopeningFolder || isLoadingFolder}
				onclick={onReopenSaved}
			>
				{isReopeningFolder ? 'Reopening…' : `Reopen "${savedFolder.name || 'last folder'}"`}
			</button>
			<button
				type="button"
				class="btn btn-ghost btn-sm"
				disabled={isReopeningFolder || isLoadingFolder}
				onclick={onForgetSaved}
			>
				Forget
			</button>
		{/if}
		<button
			type="button"
			class={savedFolder ? 'btn btn-sm' : 'btn btn-accent btn-sm'}
			disabled={isLoadingFolder}
			onclick={onOpenPicker}
		>
			Open folder
		</button>
	{:else}
		<label
			for="folder-input"
			class="btn btn-accent btn-sm"
			data-disabled={isLoadingFolder ? 'true' : undefined}
			aria-disabled={isLoadingFolder ? 'true' : undefined}
			title="Choose a folder containing PDFs and a .pntr index"
		>
			Choose folder
		</label>
	{/if}

	<!-- Always kept in DOM for Firefox/Safari fallback & Playwright setInputFiles -->
	<input
		id="folder-input"
		class="sr-only"
		bind:this={fileInputEl}
		type="file"
		multiple
		tabindex={supportsDirectoryPicker ? -1 : undefined}
		aria-hidden={supportsDirectoryPicker ? 'true' : undefined}
		aria-label="Choose folder"
		onchange={onFileInputChange}
		{...webkitDirAttrs}
	/>
</div>

<style>
	.folder-control {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		min-inline-size: 0;
	}

	.folder-trigger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-block-size: var(--control-sm);
		padding-block: var(--space-1);
		padding-inline: var(--space-2-5);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-sm);
		background-color: var(--surface);
		color: var(--fg);
		font-size: var(--text-xs);
		line-height: 1.1;
		cursor: pointer;
		max-inline-size: min(26rem, 62vw);
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			border-color var(--dur-fast) var(--ease-snappy);
	}

	.folder-trigger:hover:not(:disabled) {
		background-color: var(--surface-control);
		border-color: var(--border-strong);
	}

	.folder-trigger:active:not(:disabled) {
		transform: translateY(1px);
	}

	.folder-trigger:disabled {
		opacity: 0.55;
		cursor: wait;
	}

	label[data-disabled='true'] {
		opacity: 0.45;
		pointer-events: none;
	}

	.folder-icon {
		color: var(--accent);
		flex-shrink: 0;
	}

	.folder-name {
		font-weight: 600;
		color: var(--fg);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.folder-sep {
		inline-size: 1px;
		block-size: var(--space-3);
		background-color: var(--border-strong);
		flex-shrink: 0;
	}

	.folder-action {
		color: var(--fg-muted);
		font-weight: 500;
		flex-shrink: 0;
		transition: color var(--dur-fast) var(--ease-snappy);
	}

	.folder-trigger:hover .folder-action {
		color: var(--fg);
	}
</style>
