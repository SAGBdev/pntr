<script lang="ts">
	import type { ResolvedSearchMode, SearchMode } from '#lib';

	interface Props {
		query: string;
		placeholder: string;
		selectedMode: SearchMode;
		activeMode: ResolvedSearchMode;
		modeBadgeText: string;
		modeDescription: string;
		modelSupported: boolean;
		isPendingSemantic: boolean;
		isEmbeddingQuery: boolean;
		inputEl?: HTMLInputElement | null;
		onInput: (value: string) => void;
		onSubmit: () => void;
		onSelectMode: (mode: SearchMode) => void;
		onClear: () => void;
	}

	let {
		query,
		placeholder,
		selectedMode,
		activeMode,
		modeBadgeText,
		modeDescription,
		modelSupported,
		isPendingSemantic,
		isEmbeddingQuery,
		inputEl = $bindable(null),
		onInput,
		onSubmit,
		onSelectMode,
		onClear
	}: Props = $props();

	function handleFormSubmit(event: SubmitEvent): void {
		event.preventDefault();
		onSubmit();
	}

	function handleInput(event: Event): void {
		onInput((event.currentTarget as HTMLInputElement).value);
	}
</script>

<search class="bento-card search-card area-search" aria-label="Search documents">
	<form class="search-form" onsubmit={handleFormSubmit}>
		<div class="input-row">
			<label class="sr-only" for="search-input">Search</label>
			<kbd class="keycap search-keycap" aria-hidden="true">/</kbd>
			<input
				id="search-input"
				class="search-input mono"
				bind:this={inputEl}
				type="search"
				{placeholder}
				value={query}
				oninput={handleInput}
				autocomplete="off"
				spellcheck="false"
			/>
			{#if query.length > 0}
				<button type="button" class="clear-btn mono" aria-label="Clear search" onclick={onClear}>
					×
				</button>
			{/if}
			<output class="mode-output mono" aria-live="polite" data-mode={activeMode}>
				<span class="mode-pill-text">{modeBadgeText}</span>
				{#if isPendingSemantic}
					<span class="onnx-state"> (waiting for ONNX…)</span>
				{:else if isEmbeddingQuery}
					<span class="onnx-state"> (running ONNX…)</span>
				{/if}
			</output>
		</div>

		<div class="controls-row">
			<fieldset class="mode-segmented">
				<legend class="sr-only">Search mode</legend>
				<button
					type="button"
					class="seg-btn mono"
					aria-pressed={selectedMode === 'auto'}
					title="Automatically choose Regex, Lexical, or Hybrid (Lexical + ONNX)"
					onclick={() => onSelectMode('auto')}
				>
					Auto
				</button>
				<button
					type="button"
					class="seg-btn mono"
					aria-pressed={selectedMode === 'hybrid'}
					disabled={!modelSupported}
					title={modelSupported
						? 'Combine instant lexical search with local ONNX semantic embeddings'
						: 'Disabled because the index model is unsupported'}
					onclick={() => onSelectMode('hybrid')}
				>
					Hybrid
				</button>
				<button
					type="button"
					class="seg-btn mono"
					aria-pressed={selectedMode === 'lexical'}
					title="Instant accent-folded BM25 word and quoted phrase search"
					onclick={() => onSelectMode('lexical')}
				>
					Lexical
				</button>
				<button
					type="button"
					class="seg-btn mono"
					aria-pressed={selectedMode === 'regex'}
					title="Match JavaScript regular expressions against raw page text"
					onclick={() => onSelectMode('regex')}
				>
					Regex
				</button>
			</fieldset>
			<p class="mode-hint">{modeDescription}</p>
		</div>
	</form>
</search>

<style>
	.search-card {
		padding: var(--space-3) var(--space-4);
	}

	.search-form {
		display: grid;
		gap: var(--space-3);
	}

	.input-row {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding-inline: var(--space-3);
		min-block-size: 3rem;
		border-radius: var(--radius-md);
		background-color: var(--surface-control);
		border: 1px solid var(--border-strong);
		transition: border-color var(--dur-fast) var(--ease-snappy);
	}

	.input-row:has(.search-input:focus) {
		outline: 2px solid var(--focus-ring);
		outline-offset: 2px;
	}

	.search-keycap {
		background-color: var(--surface);
	}

	.search-input {
		flex: 1 1 auto;
		min-inline-size: 0;
		min-block-size: var(--control-md);
		border: 0;
		background: transparent;
		font-size: var(--text-md);
		color: var(--fg);
		padding-block: var(--space-2);
	}

	.search-input:focus {
		outline: none;
	}

	.search-input::placeholder {
		color: var(--fg-muted);
	}

	.search-input::-webkit-search-cancel-button {
		display: none;
	}

	.clear-btn {
		display: inline-grid;
		place-items: center;
		min-inline-size: var(--control-sm);
		min-block-size: var(--control-sm);
		padding: 0;
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-pill);
		background-color: var(--surface);
		color: var(--fg-muted);
		font-size: var(--text-md);
		line-height: 1;
		flex-shrink: 0;
	}

	.clear-btn:hover {
		color: var(--fg);
	}

	.mode-output {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		flex-shrink: 0;
		min-block-size: var(--control-sm);
		padding-block: var(--space-1);
		padding-inline: var(--space-2-5);
		border-radius: var(--radius-sm);
		font-size: var(--text-xs);
		font-weight: 700;
		letter-spacing: 0.03em;
		white-space: nowrap;
		background-color: var(--surface);
		color: var(--fg-muted);
	}

	.mode-output[data-mode='lexical'] {
		color: var(--match-lexical);
	}

	.mode-output[data-mode='hybrid'] {
		color: var(--match-hybrid);
	}

	.mode-output[data-mode='regex'] {
		color: var(--match-regex);
	}

	.onnx-state {
		font-weight: 500;
		color: var(--fg-muted);
	}

	.controls-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-4);
	}

	/* Recessed segmented switcher inspired by oklch.com OKLCH | LCH control */
	.mode-segmented {
		display: inline-flex;
		align-items: center;
		padding: var(--space-0-5);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		background-color: var(--surface-control);
		gap: var(--space-0-5);
	}

	.seg-btn {
		min-block-size: var(--control-sm);
		padding-block: var(--space-1);
		padding-inline: var(--space-3);
		border: 1px solid transparent;
		border-radius: calc(var(--radius-md) - var(--space-0-5));
		background-color: transparent;
		color: var(--fg-muted);
		font-size: var(--text-xs);
		font-weight: 600;
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			border-color var(--dur-fast) var(--ease-snappy),
			color var(--dur-fast) var(--ease-snappy);
	}

	.seg-btn:focus-visible {
		position: relative;
		z-index: 1;
	}

	.seg-btn:hover:not(:disabled):not([aria-pressed='true']) {
		color: var(--fg);
	}

	.seg-btn[aria-pressed='true'] {
		background-color: light-dark(
			var(--surface),
			color-mix(in oklab, var(--accent) 24%, var(--surface-control))
		);
		border-color: var(--accent-border);
		color: var(--fg);
		font-weight: 700;
	}

	.mode-hint {
		font-size: var(--text-base);
		color: var(--fg-muted);
		min-inline-size: 0;
	}

	@media (max-width: 40rem) {
		.input-row {
			flex-wrap: wrap;
			padding-block: var(--space-2);
		}

		.mode-output {
			margin-inline-start: auto;
		}
	}
</style>
