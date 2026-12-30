<script lang="ts">
	import type { ResolvedSearchMode, SearchHit } from '#lib';
	import ResultRow from './ResultRow.svelte';

	type MatchKind = 'regex' | 'lexical' | 'semantic' | 'hybrid';
	type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';

	interface DisplayHit {
		hit: SearchHit;
		matchKind: MatchKind;
		matchLabel: string;
	}

	interface Props {
		query: string;
		selectedSubject: string | null;
		scopedPageCount: number;
		totalPageCount: number;
		totalMatches: number;
		displayHits: DisplayHit[];
		activeHitIndex: number;
		searchMs: number | null;
		activeMode: ResolvedSearchMode;
		hitBreakdown: string;
		searchError: string | null;
		isPendingSemantic: boolean;
		isEmbeddingQuery: boolean;
		semanticAvailable: boolean;
		semanticState: SemanticState;
		pdfMap: Record<string, File>;
		copiedKey: string | null;
		resultsListEl?: HTMLOListElement | null;
		onOpenHit: (hit: SearchHit) => void;
		onCopyHit: (hit: SearchHit) => void;
	}

	let {
		query,
		selectedSubject,
		scopedPageCount,
		totalPageCount,
		totalMatches,
		displayHits,
		activeHitIndex,
		searchMs,
		activeMode,
		hitBreakdown,
		searchError,
		isPendingSemantic,
		isEmbeddingQuery,
		semanticAvailable,
		semanticState,
		pdfMap,
		copiedKey,
		resultsListEl = $bindable(null),
		onOpenHit,
		onCopyHit
	}: Props = $props();
</script>

<section class="bento-card results-card area-results" aria-label="Search results">
	<header class="results-head">
		<h2>Results</h2>
		{#if query.trim() !== ''}
			<output class="results-stats mono tabular" aria-live="polite">
				<strong>{totalMatches}</strong> match{totalMatches === 1 ? '' : 'es'}
				{#if displayHits.length < totalMatches}
					(top {displayHits.length})
				{/if}
				{#if searchMs !== null}
					· {searchMs.toFixed(1)} ms
				{/if}
				· {activeMode}
				{#if hitBreakdown}
					({hitBreakdown})
				{/if}
				{#if isPendingSemantic}
					· waiting for ONNX…
				{:else if isEmbeddingQuery}
					· running ONNX…
				{/if}
			</output>
		{:else}
			<span class="results-stats mono tabular">
				{#if selectedSubject}
					<strong>{selectedSubject}</strong> · {scopedPageCount} indexed page{scopedPageCount === 1
						? ''
						: 's'}
				{:else}
					{totalPageCount} pages indexed
				{/if}
			</span>
		{/if}
	</header>

	{#if searchError}
		<p class="alert-banner results-alert" role="alert">{searchError}</p>
	{/if}

	<div class="results-scroll">
		{#if query.trim() === ''}
			<div class="results-idle">
				<p class="idle-title mono">
					{#if selectedSubject}
						Ready to search {selectedSubject}
						<span class="idle-scope tabular">
							({scopedPageCount} indexed page{scopedPageCount === 1 ? '' : 's'})
						</span>
					{:else}
						Ready to search {totalPageCount} indexed pages
					{/if}
				</p>
				<p class="idle-hint">
					Type keywords, <code>"exact phrases"</code>, or <code>/regex/</code> to jump straight to
					matching pages.
					{#if semanticAvailable && semanticState === 'warming-up'}
						Regex and lexical search are ready while the semantic model loads.
					{/if}
				</p>
			</div>
		{:else if displayHits.length === 0 && !searchError}
			<div class="results-idle">
				<p class="idle-title mono">No matches found.</p>
				<p class="idle-hint">
					Try broadening the query, switching mode, or clearing the subject filter.
				</p>
			</div>
		{:else}
			<ol class="results-list" bind:this={resultsListEl}>
				{#each displayHits as { hit, matchKind, matchLabel }, index (`${hit.fileIdx}:${hit.pageNum}`)}
					<li>
						<ResultRow
							{hit}
							{matchKind}
							{matchLabel}
							isActive={index === activeHitIndex}
							canOpen={Object.hasOwn(pdfMap, hit.path)}
							isCopied={copiedKey === `${hit.fileIdx}:${hit.pageNum}`}
							onOpen={() => onOpenHit(hit)}
							onCopy={() => onCopyHit(hit)}
						/>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
</section>

<style>
	.results-card {
		display: flex;
		flex-direction: column;
		padding: 0;
		overflow: hidden;
		min-block-size: 16rem;
	}

	.results-head {
		display: flex;
		flex-shrink: 0;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-2);
		padding-block: var(--space-3);
		padding-inline: var(--space-4);
		border-block-end: 1px solid var(--border);
		min-block-size: 2.625rem;
	}

	.results-head h2 {
		font-size: var(--text-xs);
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--fg-muted);
	}

	.results-stats {
		font-size: var(--text-xs);
		color: var(--fg-muted);
		min-block-size: var(--space-4);
	}

	.results-stats strong {
		color: var(--fg);
	}

	.results-alert {
		flex-shrink: 0;
		margin: var(--space-3) var(--space-4) 0;
	}

	.results-scroll {
		flex: 1 1 0;
		overflow-y: auto;
		min-block-size: 0;
		container-type: inline-size;
		container-name: results;
		scrollbar-width: thin;
		scrollbar-color: var(--border-strong) transparent;
	}

	.results-list li:last-child :global(.result-row) {
		border-block-end: 0;
	}

	.results-idle {
		display: grid;
		place-content: center;
		text-align: center;
		gap: var(--space-2);
		padding: var(--space-6) var(--space-4);
		min-block-size: 100%;
	}

	.idle-title {
		font-size: var(--text-md);
		font-weight: 600;
		color: var(--fg);
	}

	.idle-scope {
		font-weight: 400;
		color: var(--fg-muted);
	}

	.idle-hint {
		font-size: var(--text-base);
		color: var(--fg-muted);
		max-inline-size: 52ch;
		margin-inline: auto;
	}
</style>
