<script lang="ts">
	interface Props {
		subjects: string[];
		selectedSubject: string | null;
		onSelectSubject: (subject: string | null) => void;
	}

	let { subjects, selectedSubject, onSelectSubject }: Props = $props();
</script>

<fieldset class="bento-card subjects-panel area-subjects" aria-label="Subject filter">
	<legend class="panel-eyebrow">Subjects</legend>
	<div class="subject-list">
		<button
			type="button"
			class="subject-item mono"
			aria-pressed={selectedSubject === null}
			title="All subjects"
			onclick={() => onSelectSubject(null)}
		>
			All
		</button>
		{#each subjects as subject (subject)}
			<button
				type="button"
				class="subject-item mono"
				aria-pressed={selectedSubject === subject}
				title={subject}
				onclick={() => onSelectSubject(subject)}
			>
				{subject}
			</button>
		{/each}
	</div>
</fieldset>

<style>
	/* Split-screen / mobile: sleek single-row horizontal chip strip */
	.subjects-panel {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding-block: var(--space-2);
		padding-inline: var(--space-3);
		border-radius: var(--radius-md);
		overflow: hidden;
	}

	.panel-eyebrow {
		float: inline-start;
		font-family: var(--font-mono);
		font-size: var(--text-2xs);
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--fg-muted);
		flex-shrink: 0;
		margin-inline-end: var(--space-2);
		line-height: var(--control-sm);
	}

	.subject-list {
		display: flex;
		align-items: center;
		flex-wrap: nowrap;
		gap: var(--space-1);
		padding: var(--space-1);
		overflow-x: auto;
		scrollbar-width: thin;
		scrollbar-color: var(--border-strong) transparent;
		min-inline-size: 0;
	}

	.subject-item {
		flex-shrink: 0;
		min-inline-size: var(--control-sm);
		min-block-size: var(--control-sm);
		padding-block: var(--space-1);
		padding-inline: var(--space-2-5);
		border: 1px solid transparent;
		border-radius: var(--radius-pill);
		background-color: transparent;
		color: var(--fg-muted);
		font-size: var(--text-xs);
		font-weight: 500;
		text-align: start;
		white-space: nowrap;
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			color var(--dur-fast) var(--ease-snappy);
	}

	.subject-item:hover:not([aria-pressed='true']) {
		background-color: color-mix(in oklab, var(--surface-control) 75%, transparent);
		color: var(--fg);
	}

	.subject-item[aria-pressed='true'] {
		background-color: var(--accent);
		color: var(--fg-on-accent);
		font-weight: 700;
	}

	/* Full laptop/desktop (1024px+): airy top-left primary control rail */
	@media (min-width: 64rem) {
		.subjects-panel {
			display: block;
			padding: var(--space-3);
			border-radius: var(--radius-lg);
			overflow-y: auto;
			scrollbar-width: thin;
			scrollbar-color: var(--border-strong) transparent;
		}

		.panel-eyebrow {
			inline-size: 100%;
			margin-inline-end: 0;
			margin-block-end: var(--space-1);
			padding-inline: var(--space-3);
			line-height: 1.15;
		}

		.subject-list {
			clear: both;
			flex-direction: column;
			align-items: stretch;
			overflow-x: visible;
			gap: var(--space-1);
		}

		.subject-item {
			inline-size: 100%;
			min-block-size: var(--control-md);
			padding-block: var(--space-1-5);
			padding-inline: var(--space-2-5);
			border-radius: var(--radius-sm);
			overflow: hidden;
			text-overflow: ellipsis;
		}
	}
</style>
