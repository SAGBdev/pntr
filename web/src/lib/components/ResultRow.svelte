<script lang="ts">
	import { splitHighlights, type PageArea, type SearchHit } from '#lib';

	type MatchKind = 'regex' | 'lexical' | 'semantic' | 'hybrid';

	interface Props {
		hit: SearchHit;
		matchKind: MatchKind;
		matchLabel: string;
		isActive: boolean;
		canOpen: boolean;
		isCopied: boolean;
		onOpen: () => void;
		onCopy: () => void;
	}

	let { hit, matchKind, matchLabel, isActive, canOpen, isCopied, onOpen, onCopy }: Props = $props();

	const pageAreaLabel = $derived.by(() => {
		if (!hit.pageArea) return null;
		const area: PageArea = hit.pageArea;
		if (area === 'top') return 'Top';
		if (area === 'middle') return 'Middle';
		return 'Bottom';
	});

	const pageLabel = $derived(
		pageAreaLabel ? `p.${hit.pageNum} · ${pageAreaLabel}` : `p.${hit.pageNum}`
	);

	const segments = $derived(splitHighlights(hit.snippet, hit.highlights));
</script>

<article class="result-row" data-match-kind={matchKind} data-active={isActive ? 'true' : undefined}>
	<header class="result-head">
		<div class="result-meta">
			<span data-match-badge={matchKind}>{matchLabel}</span>
			<strong class="result-file mono" title={hit.path}>{hit.fileName}</strong>
			<span class="result-subject mono">{hit.subject}</span>
			<span class="result-page mono tabular">{pageLabel}</span>
		</div>

		<div class="result-actions">
			<button
				type="button"
				class={isActive ? 'btn btn-accent btn-sm' : 'btn btn-sm'}
				disabled={!canOpen}
				title={canOpen ? `Open ${hit.path} at page ${hit.pageNum}` : 'PDF missing from folder'}
				onclick={onOpen}
			>
				Open PDF{#if isActive}<kbd class="keycap keycap-on-accent" aria-hidden="true">↵</kbd>{/if}
			</button>
			<button
				type="button"
				class="btn btn-ghost btn-sm"
				aria-label={isCopied ? 'Copied' : `Copy "${hit.fileName} p.${hit.pageNum}"`}
				title={`Copy "${hit.fileName} p.${hit.pageNum}"`}
				onclick={onCopy}
			>
				{isCopied ? 'Copied' : 'Copy'}{#if isActive && !isCopied}<kbd
						class="keycap keycap-subtle"
						aria-hidden="true"
					>
						C
					</kbd>{/if}
			</button>
		</div>
	</header>

	<p class="result-snippet">
		{#each segments as seg, idx (idx)}
			{#if seg.mark}<mark>{seg.text}</mark>{:else}{seg.text}{/if}
		{/each}
	</p>
</article>

<style>
	.result-row {
		--row-accent: var(--border-strong);
		display: grid;
		gap: var(--space-2);
		padding-block: var(--space-3);
		padding-inline: var(--space-4);
		border-inline-start: 4px solid transparent;
		border-block-end: 1px solid var(--border);
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			border-color var(--dur-fast) var(--ease-snappy),
			box-shadow var(--dur-fast) var(--ease-snappy);
	}

	.result-row[data-match-kind='lexical'] {
		--row-accent: var(--match-lexical);
	}

	.result-row[data-match-kind='semantic'] {
		--row-accent: var(--match-semantic);
	}

	.result-row[data-match-kind='hybrid'] {
		--row-accent: var(--match-hybrid);
	}

	.result-row[data-match-kind='regex'] {
		--row-accent: var(--match-regex);
	}

	.result-row:hover {
		background-color: color-mix(in oklab, var(--surface-control) 58%, transparent);
		border-inline-start-color: color-mix(in oklab, var(--row-accent) 70%, transparent);
	}

	/* Unmistakable keyboard-active row state so ↑↓ navigation never loses place */
	.result-row[data-active='true'] {
		background-color: color-mix(in oklab, var(--accent) 14%, var(--surface));
		border-inline-start-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent-border);
	}

	.result-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
	}

	.result-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1-5);
		min-inline-size: 0;
	}

	span[data-match-badge] {
		display: inline-flex;
		align-items: center;
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: 700;
		letter-spacing: 0.04em;
		padding-block: var(--space-0-5);
		padding-inline: var(--space-2);
		border-radius: var(--radius-xs);
		color: var(--row-accent);
		background-color: color-mix(in oklab, var(--row-accent) 14%, var(--surface));
		border: 1px solid color-mix(in oklab, var(--row-accent) 55%, var(--surface));
		white-space: nowrap;
	}

	.result-file {
		font-size: var(--text-base);
		font-weight: 600;
		color: var(--fg);
		overflow-wrap: anywhere;
	}

	.result-subject {
		font-size: var(--text-xs);
		color: var(--fg-muted);
		padding-block: var(--space-0-5);
		padding-inline: var(--space-1-5);
		border-radius: var(--radius-xs);
		background-color: var(--surface-control);
	}

	.result-page {
		font-size: var(--text-xs);
		color: var(--fg-muted);
		white-space: nowrap;
	}

	.result-actions {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1-5);
		flex-shrink: 0;
	}

	.keycap-on-accent {
		min-inline-size: 1.125rem;
		block-size: 1.125rem;
		font-size: var(--text-2xs);
		color: var(--fg-on-accent);
		border-color: color-mix(in oklab, var(--fg-on-accent) 45%, transparent);
	}

	.keycap-subtle {
		min-inline-size: 1.125rem;
		block-size: 1.125rem;
		font-size: var(--text-2xs);
	}

	.result-snippet {
		font-size: var(--text-md);
		line-height: 1.5;
		color: color-mix(in oklab, var(--fg) 88%, var(--fg-muted));
		max-inline-size: 76ch;
		overflow-wrap: anywhere;
	}

	/* Split-screen / narrow results container adapts cleanly without cramping */
	@container results (max-width: 36rem) {
		.result-head {
			flex-direction: column;
			align-items: stretch;
		}

		.result-actions {
			justify-content: flex-end;
		}
	}
</style>
