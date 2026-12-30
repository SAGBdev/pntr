<script lang="ts">
	interface Props {
		command: string;
		copied: boolean;
		copyLabel?: string;
		useLocalClone?: boolean;
		onCopy: () => void;
		onToggleLocalClone?: () => void;
	}

	let {
		command,
		copied,
		copyLabel = 'Copy',
		useLocalClone = false,
		onCopy,
		onToggleLocalClone
	}: Props = $props();
</script>

<div class="cmd-strip">
	<code title={command}>{command}</code>
	<button type="button" class="btn btn-sm" onclick={onCopy}>
		{copied ? 'Copied' : copyLabel}
	</button>
</div>
{#if onToggleLocalClone}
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
{/if}
