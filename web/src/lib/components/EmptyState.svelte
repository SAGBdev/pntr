<script lang="ts">
	import type { LoadedFolder, SavedFolderEntry } from '#lib';
	import CopyCommandStrip from './CopyCommandStrip.svelte';

	interface Props {
		state: 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index';
		folder: LoadedFolder | null;
		savedFolder: SavedFolderEntry | null;
		supportsDirectoryPicker: boolean;
		isReopeningFolder: boolean;
		isLoadingFolder: boolean;
		folderLoadLabel: string;
		reason?: string;
		indexCommand: string;
		commandCopied: boolean;
		useLocalClone: boolean;
		onOpenPicker: () => void;
		onReopenSaved: () => void;
		onCopyCommand: () => void;
		onToggleLocalClone: () => void;
		onDropDataTransfer: (dataTransfer: DataTransfer | null) => void;
	}

	let {
		state: viewState,
		folder,
		savedFolder,
		supportsDirectoryPicker,
		isReopeningFolder,
		isLoadingFolder,
		folderLoadLabel,
		reason = '',
		indexCommand,
		commandCopied,
		useLocalClone,
		onOpenPicker,
		onReopenSaved,
		onCopyCommand,
		onToggleLocalClone,
		onDropDataTransfer
	}: Props = $props();

	let dragDepth = $state(0);
	const isDragOver = $derived(dragDepth > 0 && !isLoadingFolder);

	function hasFiles(event: DragEvent): boolean {
		return Array.from(event.dataTransfer?.types ?? []).includes('Files');
	}

	function handleDragEnter(event: DragEvent): void {
		if (!hasFiles(event) || isLoadingFolder) return;
		event.preventDefault();
		dragDepth += 1;
	}

	function handleDragOver(event: DragEvent): void {
		if (!hasFiles(event) || isLoadingFolder) return;
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'copy';
		}
	}

	function handleDragLeave(): void {
		if (dragDepth > 0) {
			dragDepth -= 1;
		}
	}

	function handleDrop(event: DragEvent): void {
		if (!hasFiles(event) && (event.dataTransfer?.files.length ?? 0) === 0) return;
		event.preventDefault();
		dragDepth = 0;
		if (isLoadingFolder) return;
		onDropDataTransfer(event.dataTransfer);
	}

	const isAlert = $derived(viewState === 'schema-mismatch' || viewState === 'invalid-index');

	const sectionLabel = $derived.by(() => {
		if (viewState === 'empty') return 'Getting started';
		if (viewState === 'missing-index') return 'Missing index';
		if (viewState === 'schema-mismatch') return 'Schema mismatch';
		return 'Invalid index';
	});

	const eyebrow = $derived.by(() => {
		if (viewState === 'empty') return 'READY · LOCAL-FIRST';
		if (viewState === 'missing-index') return 'INDEX REQUIRED';
		if (viewState === 'schema-mismatch') return 'VERSION MISMATCH';
		return 'UNREADABLE INDEX';
	});

	const heading = $derived.by(() => {
		if (viewState === 'empty') return 'No folder loaded';
		if (viewState === 'missing-index') return 'Missing .pntr index';
		if (viewState === 'schema-mismatch') return 'Incompatible index version';
		return 'Could not read .pntr index';
	});
</script>

<section
	class="empty-layout"
	aria-label={sectionLabel}
	role={isAlert ? 'alert' : undefined}
	ondragenter={handleDragEnter}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
>
	<article
		class="bento-card hero-card"
		data-tone={isAlert ? 'error' : 'neutral'}
		data-drag-over={isDragOver ? 'true' : undefined}
		aria-busy={isLoadingFolder ? 'true' : undefined}
	>
		<p class="eyebrow mono">{eyebrow}</p>
		<h2>{heading}</h2>

		{#if viewState === 'empty'}
			<p class="lead">
				Point this reader at a university subject folder containing PDFs and a
				<code>.pntr</code> index. Everything runs locally in your browser.
			</p>
			<div class="hero-actions">
				{#if supportsDirectoryPicker}
					{#if savedFolder}
						<button
							type="button"
							class="btn btn-accent"
							disabled={isReopeningFolder || isLoadingFolder}
							onclick={onReopenSaved}
						>
							{isReopeningFolder ? 'Reopening…' : `Reopen "${savedFolder.name || 'last folder'}"`}
						</button>
					{/if}
					<button
						type="button"
						class={savedFolder ? 'btn' : 'btn btn-accent'}
						disabled={isLoadingFolder}
						onclick={onOpenPicker}
					>
						Open folder
					</button>
				{:else}
					<label
						for="folder-input"
						class="btn btn-accent"
						data-disabled={isLoadingFolder ? 'true' : undefined}
						aria-disabled={isLoadingFolder ? 'true' : undefined}
					>
						Choose folder
					</label>
				{/if}
				<p class="drop-hint mono" data-active={isDragOver ? 'true' : undefined}>
					{isDragOver ? 'Drop folder to open' : 'or drop a folder here'}
				</p>
			</div>
		{:else if viewState === 'missing-index' && folder}
			<p class="lead">
				Folder <strong>{folder.name || '(selected folder)'}</strong> contains
				<strong>{folder.pdfs.length}</strong> PDF file{folder.pdfs.length === 1 ? '' : 's'}, but no
				<code>.pntr</code> file was found at its root.
			</p>
			{#if isDragOver}
				<p class="drop-hint mono" data-active="true">Drop folder to open</p>
			{/if}
		{:else}
			<p class="lead">{reason}</p>
			{#if isDragOver}
				<p class="drop-hint mono" data-active="true">Drop folder to open</p>
			{/if}
		{/if}

		{#if isLoadingFolder}
			<div class="load-status" role="status" aria-live="polite">
				<progress class="load-progress" aria-label={folderLoadLabel}></progress>
				<span class="mono">{folderLoadLabel}</span>
			</div>
		{/if}

		<div class="cmd-block">
			<p class="cmd-label mono">
				{#if viewState === 'empty'}
					First time indexing? Run offline:
				{:else if viewState === 'missing-index'}
					Index it offline with:
				{:else}
					Rebuild the index with:
				{/if}
			</p>
			<CopyCommandStrip
				command={indexCommand}
				copied={commandCopied}
				copyLabel="Copy command"
				{useLocalClone}
				onCopy={onCopyCommand}
				{onToggleLocalClone}
			/>
		</div>
	</article>

	{#if viewState === 'empty'}
		<ul class="capability-grid" aria-label="Search capabilities">
			<li class="bento-card cap-card">
				<span class="cap-dot" style:--dot="var(--match-lexical)" aria-hidden="true"></span>
				<h3 class="cap-title">Lexical BM25</h3>
				<p class="cap-desc">Instant word, prefix, and quoted phrase search with accent folding.</p>
			</li>
			<li class="bento-card cap-card">
				<span class="cap-dot" style:--dot="var(--match-hybrid)" aria-hidden="true"></span>
				<h3 class="cap-title">Local ONNX Hybrid</h3>
				<p class="cap-desc">Conceptual semantic recall in a Web Worker — zero cloud calls.</p>
			</li>
			<li class="bento-card cap-card">
				<span class="cap-dot" style:--dot="var(--match-regex)" aria-hidden="true"></span>
				<h3 class="cap-title">Raw Regex</h3>
				<p class="cap-desc">
					Match equations, codes, and <code>/patterns/</code> across every page.
				</p>
			</li>
		</ul>
	{/if}
</section>

<style>
	.empty-layout {
		display: grid;
		gap: var(--space-3);
		inline-size: min(100%, 46rem);
	}

	.hero-card {
		display: grid;
		gap: var(--space-4);
		padding: clamp(1.25rem, 1rem + 1.2vw, 2rem);
		border: 1px solid transparent;
		transition:
			border-color var(--dur-fast) var(--ease-snappy),
			background-color var(--dur-fast) var(--ease-snappy);
	}

	.hero-card[data-tone='error'] {
		border-color: color-mix(in oklch, var(--status-error) 45%, transparent);
	}

	.hero-card[data-drag-over='true'] {
		border-style: dashed;
		border-color: var(--accent);
		background-color: color-mix(in oklab, var(--accent) 8%, var(--surface));
	}

	.eyebrow {
		font-size: var(--text-xs);
		font-weight: 600;
		letter-spacing: 0.08em;
		color: var(--accent);
	}

	.hero-card[data-tone='error'] .eyebrow {
		color: var(--status-error);
	}

	h2 {
		font-size: clamp(1.375rem, 1.15rem + 0.9vw, 1.875rem);
		letter-spacing: -0.025em;
	}

	.lead {
		color: var(--fg-muted);
		max-inline-size: 62ch;
	}

	.lead strong {
		color: var(--fg);
	}

	.hero-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2) var(--space-3);
	}

	.hero-actions label[data-disabled='true'] {
		opacity: 0.45;
		pointer-events: none;
	}

	.drop-hint {
		font-size: var(--text-xs);
		color: var(--fg-muted);
	}

	.drop-hint[data-active='true'] {
		color: var(--accent);
		font-weight: 600;
	}

	.load-status {
		display: grid;
		gap: var(--space-2);
		font-size: var(--text-xs);
		color: var(--fg-muted);
	}

	.load-progress {
		appearance: none;
		inline-size: 100%;
		block-size: 0.25rem;
		border: 0;
		border-radius: var(--radius-pill);
		overflow: hidden;
		background-color: var(--surface-control);
	}

	.load-progress:indeterminate {
		background-image: linear-gradient(
			90deg,
			transparent 0%,
			var(--accent) 45%,
			var(--accent) 55%,
			transparent 100%
		);
		background-size: 40% 100%;
		background-repeat: no-repeat;
		animation: pntr-indeterminate 1.2s var(--ease-snappy) infinite;
	}

	.load-progress::-webkit-progress-bar {
		background-color: transparent;
	}

	.load-progress::-webkit-progress-value {
		background-color: var(--accent);
	}

	.load-progress::-moz-progress-bar {
		background-color: transparent;
	}

	@keyframes pntr-indeterminate {
		from {
			background-position: -40% 0;
		}
		to {
			background-position: 140% 0;
		}
	}

	.cmd-block {
		display: grid;
		gap: var(--space-2);
		padding-block-start: var(--space-3);
		border-block-start: 1px solid var(--border);
	}

	.cmd-label {
		font-size: var(--text-xs);
		color: var(--fg-muted);
	}

	.capability-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
		gap: var(--space-3);
	}

	.cap-card {
		display: grid;
		gap: var(--space-2);
		align-content: start;
		padding: var(--space-4);
	}

	.cap-dot {
		inline-size: var(--space-2-5);
		block-size: var(--space-2-5);
		border-radius: 2px;
		transform: rotate(45deg);
		background-color: var(--dot);
	}

	.cap-title {
		font-size: var(--text-base);
		font-weight: 600;
	}

	.cap-desc {
		font-size: var(--text-base);
		color: var(--fg-muted);
		line-height: 1.5;
	}
</style>
