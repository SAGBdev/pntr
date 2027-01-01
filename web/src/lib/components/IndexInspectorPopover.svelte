<script lang="ts">
	import {
		SUPPORTED_CONTAINER_VERSION,
		SUPPORTED_SCHEMA_VERSION,
		type LoadedFolder,
		type ParsedPointer
	} from '#lib';
	import CopyCommandStrip from './CopyCommandStrip.svelte';

	type IndexState = 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index' | 'loaded';

	interface Props {
		id: string;
		appState: IndexState;
		folder: LoadedFolder | null;
		parsedPointer: ParsedPointer | null;
		indexCommand: string;
		commandCopied: boolean;
		onCopyCommand: () => void;
		onClose: () => void;
	}

	let {
		id,
		appState,
		folder,
		parsedPointer,
		indexCommand,
		commandCopied,
		onCopyCommand,
		onClose
	}: Props = $props();

	const APP_VERSION = 'v0.3.0';
	const REPO_URL = 'https://github.com/SAGBdev/pntr';

	function formatBytes(bytes: number): string {
		if (!Number.isFinite(bytes) || bytes < 0) return '—';
		if (bytes < 1024) return `${bytes} B`;
		const kib = bytes / 1024;
		if (kib < 1024) return `${kib.toFixed(1)} KiB`;
		return `${(kib / 1024).toFixed(2)} MiB`;
	}

	function formatTimestamp(iso: string | undefined): string {
		if (!iso) return '—';
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return iso;
		return date.toLocaleString(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short'
		});
	}

	const statusLabel = $derived.by(() => {
		if (appState === 'empty') return 'No folder loaded';
		if (appState === 'missing-index') return 'Missing .pntr file';
		if (appState === 'schema-mismatch') return 'Schema mismatch';
		if (appState === 'invalid-index') return 'Invalid or corrupt .pntr';
		return 'Index ready';
	});

	const statusTone = $derived.by(() => {
		if (appState === 'loaded') return 'ok';
		if (appState === 'schema-mismatch' || appState === 'missing-index') return 'warn';
		if (appState === 'invalid-index') return 'error';
		return 'muted';
	});

	const versionLabel = $derived.by(() => {
		if (parsedPointer?.status === 'ok') {
			return `container v${SUPPORTED_CONTAINER_VERSION} / schema v${parsedPointer.header.schema_version}`;
		}
		if (parsedPointer?.status === 'schema_mismatch') {
			const c = parsedPointer.containerVersion ?? '?';
			const s = parsedPointer.schemaVersion ?? '?';
			return `container v${c} / schema v${s} (expected v${SUPPORTED_CONTAINER_VERSION}/v${SUPPORTED_SCHEMA_VERSION})`;
		}
		return '—';
	});

	const fileSizeLabel = $derived(folder?.pointerFile ? formatBytes(folder.pointerFile.size) : '—');

	const generatedAtLabel = $derived.by(() => {
		if (parsedPointer?.status === 'ok') {
			return formatTimestamp(parsedPointer.header.generated_at);
		}
		if (parsedPointer?.status === 'schema_mismatch' && parsedPointer.header?.generated_at) {
			return formatTimestamp(parsedPointer.header.generated_at);
		}
		return '—';
	});

	const modelLabel = $derived.by(() => {
		if (parsedPointer?.status === 'ok') {
			return parsedPointer.header.model.id;
		}
		if (parsedPointer?.status === 'schema_mismatch' && parsedPointer.header?.model.id) {
			return parsedPointer.header.model.id;
		}
		return '—';
	});
</script>

<div
	{id}
	class="inspector-popover"
	role="dialog"
	aria-modal="false"
	aria-label=".pntr index inspector"
>
	<header class="inspector-header">
		<span class="inspector-title mono">.pntr index</span>
		<span class="inspector-status mono" data-tone={statusTone}>{statusLabel}</span>
		<button
			type="button"
			class="inspector-close"
			aria-label="Close index inspector"
			onclick={onClose}
		>
			<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
				<path
					d="M4 4l8 8M12 4l-8 8"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
				/>
			</svg>
		</button>
	</header>

	<dl class="inspector-meta mono">
		<div>
			<dt>Format</dt>
			<dd class="tabular">{versionLabel}</dd>
		</div>
		<div>
			<dt>File size</dt>
			<dd class="tabular">{fileSizeLabel}</dd>
		</div>
		<div>
			<dt>Last indexed</dt>
			<dd>{generatedAtLabel}</dd>
		</div>
		<div>
			<dt>Model</dt>
			<dd>{modelLabel}</dd>
		</div>
	</dl>

	{#if appState !== 'loaded' && parsedPointer && 'reason' in parsedPointer}
		<p class="inspector-reason">{parsedPointer.reason}</p>
	{/if}

	<div class="inspector-cmd">
		<p class="inspector-cmd-label mono">Re-index folder</p>
		<CopyCommandStrip command={indexCommand} copied={commandCopied} onCopy={onCopyCommand} />
	</div>

	<footer class="inspector-footer mono">
		<span class="inspector-version tabular">pntr {APP_VERSION}</span>
		<a class="inspector-link" href={REPO_URL} target="_blank" rel="noopener noreferrer">
			GitHub
			<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
				<path
					d="M6.5 3.5h6v6M12.5 3.5L5.5 10.5"
					fill="none"
					stroke="currentColor"
					stroke-width="1.4"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</a>
	</footer>
</div>

<style>
	.inspector-popover {
		position: absolute;
		inset-block-start: calc(100% + var(--space-2));
		inset-inline-end: 0;
		inset-inline-start: auto;
		z-index: var(--z-popover);
		inline-size: min(24rem, calc(100vw - 2 * var(--space-3)));
		display: grid;
		gap: var(--space-3);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--border-strong);
		border-radius: var(--radius-md);
		background-color: var(--surface);
		color: var(--fg);
	}

	.inspector-header {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding-block-end: var(--space-2);
		border-block-end: 1px solid var(--border);
	}

	.inspector-title {
		font-size: var(--text-sm);
		font-weight: 600;
		color: var(--fg);
	}

	.inspector-status {
		margin-inline-start: auto;
		font-size: var(--text-xs);
		padding-block: var(--space-0-5);
		padding-inline: var(--space-2);
		border-radius: var(--radius-pill);
		background-color: var(--surface-control);
		color: var(--fg-muted);
	}

	.inspector-status[data-tone='ok'] {
		color: var(--status-ok);
		background-color: color-mix(in oklab, var(--status-ok) 14%, var(--surface));
	}

	.inspector-status[data-tone='warn'] {
		color: var(--status-warn);
		background-color: color-mix(in oklab, var(--status-warn) 14%, var(--surface));
	}

	.inspector-status[data-tone='error'] {
		color: var(--status-error);
		background-color: color-mix(in oklab, var(--status-error) 14%, var(--surface));
	}

	.inspector-close {
		display: inline-grid;
		place-items: center;
		min-inline-size: var(--control-sm);
		min-block-size: var(--control-sm);
		padding: 0;
		border: 0;
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--fg-muted);
		transition:
			background-color var(--dur-fast) var(--ease-snappy),
			color var(--dur-fast) var(--ease-snappy);
	}

	.inspector-close:hover {
		background-color: var(--surface-control);
		color: var(--fg);
	}

	.inspector-meta {
		display: grid;
		gap: var(--space-1);
		font-size: var(--text-xs);
	}

	.inspector-meta > div {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
	}

	.inspector-meta dt {
		color: var(--fg-muted);
		flex-shrink: 0;
	}

	.inspector-meta dd {
		color: var(--fg);
		text-align: end;
		overflow-wrap: anywhere;
	}

	.inspector-reason {
		font-size: var(--text-xs);
		color: var(--fg-muted);
		padding-block: var(--space-2);
		padding-inline: var(--space-3);
		border-radius: var(--radius-sm);
		background-color: var(--surface-control);
	}

	.inspector-cmd {
		display: grid;
		gap: var(--space-1);
		min-inline-size: 0;
	}

	.inspector-cmd-label {
		font-size: var(--text-xs);
		color: var(--fg-muted);
	}

	.inspector-footer {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding-block-start: var(--space-2);
		border-block-start: 1px solid var(--border);
		font-size: var(--text-xs);
		color: var(--fg-muted);
	}

	.inspector-link {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-block-size: var(--control-sm);
		padding-inline: var(--space-1);
		border-radius: var(--radius-xs);
		color: var(--fg-muted);
		text-decoration: none;
		transition: color var(--dur-fast) var(--ease-snappy);
	}

	.inspector-link:hover {
		color: var(--fg);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
</style>
