<script lang="ts">
	import type { LoadedFolder, SavedFolderEntry } from '#lib';

	interface Props {
		state: 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index';
		folder: LoadedFolder | null;
		savedFolder: SavedFolderEntry | null;
		supportsDirectoryPicker: boolean;
		isReopeningFolder: boolean;
		reason?: string;
		indexCommand: string;
		commandCopied: boolean;
		useLocalClone: boolean;
		onOpenPicker: () => void;
		onReopenSaved: () => void;
		onCopyCommand: () => void;
		onToggleLocalClone: () => void;
	}

	let {
		state: viewState,
		folder,
		savedFolder,
		supportsDirectoryPicker,
		isReopeningFolder,
		reason = '',
		indexCommand,
		commandCopied,
		useLocalClone,
		onOpenPicker,
		onReopenSaved,
		onCopyCommand,
		onToggleLocalClone
	}: Props = $props();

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

<section class="empty-layout" aria-label={sectionLabel} role={isAlert ? 'alert' : undefined}>
	<article class="bento-card hero-card" data-tone={isAlert ? 'error' : 'neutral'}>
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
							disabled={isReopeningFolder}
							onclick={onReopenSaved}
						>
							{isReopeningFolder ? 'Reopening…' : `Reopen "${savedFolder.name || 'last folder'}"`}
						</button>
					{/if}
					<button
						type="button"
						class={savedFolder ? 'btn' : 'btn btn-accent'}
						onclick={onOpenPicker}
					>
						Open folder
					</button>
				{:else}
					<label for="folder-input" class="btn btn-accent">Choose folder</label>
				{/if}
			</div>
		{:else if viewState === 'missing-index' && folder}
			<p class="lead">
				Folder <strong>{folder.name || '(selected folder)'}</strong> contains
				<strong>{folder.pdfs.length}</strong> PDF file{folder.pdfs.length === 1 ? '' : 's'}, but no
				<code>.pntr</code> file was found at its root.
			</p>
		{:else}
			<p class="lead">{reason}</p>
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
			<div class="cmd-strip">
				<code>{indexCommand}</code>
				<button type="button" class="btn btn-sm" onclick={onCopyCommand}>
					{commandCopied ? 'Copied' : 'Copy command'}
				</button>
			</div>
			<button
				type="button"
				class="cmd-alt-link"
				aria-pressed={useLocalClone}
				onclick={onToggleLocalClone}
			>
				{useLocalClone
					? 'No local clone? Switch to GitHub command'
					: 'Using a local clone? Switch to ./indexer'}
			</button>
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
	}

	.hero-card[data-tone='error'] {
		border: 1px solid color-mix(in oklch, var(--status-error) 45%, transparent);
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
		gap: var(--space-2);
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
