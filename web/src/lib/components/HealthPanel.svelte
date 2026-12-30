<script lang="ts">
	import type { DriftReport, EmbedDevice, ParsedPointerOk, PointerFileEntry } from '#lib';

	type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';

	interface Props {
		index: ParsedPointerOk;
		drift: DriftReport | null;
		driftCount: number;
		scannedFiles: PointerFileEntry[];
		errorFiles: PointerFileEntry[];
		modelMismatch: boolean;
		semanticState: SemanticState;
		semanticDevice: EmbedDevice | null;
		semanticProgress: number | null;
		semanticStatusText: string;
		semanticError: string | null;
		indexCommand: string;
		commandCopied: boolean;
		useLocalClone: boolean;
		canReloadFolder: boolean;
		isReloadingFolder: boolean;
		onCopyCommand: () => void;
		onToggleLocalClone: () => void;
		onReloadFolder: () => void;
		onRetrySemantic: () => void;
	}

	let {
		index,
		drift,
		driftCount,
		scannedFiles,
		errorFiles,
		modelMismatch,
		semanticState,
		semanticDevice,
		semanticProgress,
		semanticStatusText,
		semanticError,
		indexCommand,
		commandCopied,
		useLocalClone,
		canReloadFolder,
		isReloadingFolder,
		onCopyCommand,
		onToggleLocalClone,
		onReloadFolder,
		onRetrySemantic
	}: Props = $props();

	let footerBarEl = $state<HTMLDivElement | null>(null);
	let popoverBottomOffset = $state('3.5rem');

	function handlePopoverBeforeToggle(event: ToggleEvent): void {
		if (event.newState !== 'open' || !footerBarEl) return;
		const rect = footerBarEl.getBoundingClientRect();
		const offset = Math.max(8, Math.round(window.innerHeight - rect.top + 8));
		popoverBottomOffset = `${offset}px`;
	}

	const isOfflineSemantic = $derived(
		semanticState === 'error' && Boolean(semanticError?.startsWith('Offline'))
	);

	const modelStateLabel = $derived.by(() => {
		if (semanticState === 'warming-up') {
			return semanticProgress !== null ? `warming ${semanticProgress}%` : 'warming up';
		}
		if (semanticState === 'ready') return `ready (${semanticDevice})`;
		if (semanticState === 'unsupported') return 'unsupported';
		if (semanticState === 'error') return isOfflineSemantic ? 'offline' : 'unavailable';
		return 'idle';
	});

	const modelTitle = $derived.by(() => {
		if (semanticState === 'error' && semanticError) {
			return `${index.header.model.id} — unavailable (${semanticError})`;
		}
		return semanticStatusText
			? `${index.header.model.id} — ${semanticStatusText}`
			: index.header.model.id;
	});

	const driftSummaryTitle = $derived(
		drift
			? `Drift warning: ${drift.added.length} added, ${drift.modified.length} modified, ${drift.deleted.length} deleted`
			: ''
	);

	const scannedSummaryTitle = $derived(
		`Scanned PDFs warning: ${scannedFiles.length} file${scannedFiles.length === 1 ? '' : 's'} with image-only pages`
	);

	const errorSummaryTitle = $derived(
		`Extraction errors: ${errorFiles.length} file${errorFiles.length === 1 ? '' : 's'}`
	);
</script>

<footer
	class="status-footer"
	aria-label="Index health and status"
	data-semantic-state={semanticState}
>
	{#if modelMismatch}
		<div class="alert-banner footer-mismatch" data-tone="warn" role="status">
			<p>
				Model <code>{index.header.model.id}</code> is not supported by this reader. Semantic mode is disabled;
				regex and lexical search remain active.
			</p>
			<div class="cmd-strip footer-cmd">
				<code>{indexCommand}</code>
				<button type="button" class="btn btn-sm" onclick={onCopyCommand}>
					{commandCopied ? 'Copied' : 'Copy command'}
				</button>
			</div>
		</div>
	{:else if semanticState === 'error' && semanticError}
		<div
			class="alert-banner footer-mismatch"
			data-tone={isOfflineSemantic ? 'warn' : 'error'}
			role="status"
		>
			<p>{semanticError}</p>
			<button type="button" class="btn btn-sm" onclick={onRetrySemantic}>Retry</button>
		</div>
	{/if}

	<div class="footer-bar" bind:this={footerBarEl}>
		<div class="footer-telemetry">
			<dl class="footer-stats mono tabular">
				<div class="stat-inline">
					<dd>{index.header.stats.file_count}</dd>
					<dt>PDFs</dt>
				</div>
				<span class="sep" aria-hidden="true">·</span>
				<div class="stat-inline">
					<dd>{index.header.stats.page_count}</dd>
					<dt>pp</dt>
				</div>
				<span class="sep" aria-hidden="true">·</span>
				<div class="stat-inline">
					<dd>{index.header.stats.chunk_count}</dd>
					<dt>chunks</dt>
				</div>
			</dl>

			<span class="divider" aria-hidden="true"></span>

			<div class="model-chip mono" title={modelTitle}>
				<span class="status-dot" data-state={semanticState} aria-hidden="true"></span>
				<span class="model-name">{index.header.model.id}</span>
				<span class="model-state">{modelStateLabel}</span>
				{#if semanticState === 'warming-up' && semanticProgress !== null}
					<progress class="mini-progress" max="100" value={semanticProgress}>
						{semanticProgress}%
					</progress>
				{/if}
			</div>

			{#if drift && driftCount > 0}
				<button
					type="button"
					class="drawer-trigger mono tabular"
					data-tone="warn"
					popovertarget="pntr-health-drift"
					title={driftSummaryTitle}
				>
					<span aria-hidden="true">⚠</span>
					{driftCount} drift
				</button>
				<div
					id="pntr-health-drift"
					class="drawer-popover"
					popover="auto"
					style:--popover-bottom={popoverBottomOffset}
					onbeforetoggle={handlePopoverBeforeToggle}
					aria-label={driftSummaryTitle}
				>
					<p class="popover-title mono">{driftSummaryTitle}</p>
					<div class="cmd-strip">
						<code>{indexCommand}</code>
						<button type="button" class="btn btn-sm" onclick={onCopyCommand}>
							{commandCopied ? 'Copied' : 'Copy'}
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
					{#if canReloadFolder}
						<button
							type="button"
							class="btn btn-accent btn-sm popover-reload"
							disabled={isReloadingFolder}
							onclick={onReloadFolder}
						>
							{isReloadingFolder ? 'Reloading…' : 'Reload folder'}
						</button>
					{/if}
					{#if drift.added.length > 0}
						<h3>Added ({drift.added.length})</h3>
						<ul class="file-list mono">
							{#each drift.added as path (path)}
								<li>{path}</li>
							{/each}
						</ul>
					{/if}
					{#if drift.modified.length > 0}
						<h3>Modified ({drift.modified.length})</h3>
						<ul class="file-list mono">
							{#each drift.modified as path (path)}
								<li>{path}</li>
							{/each}
						</ul>
					{/if}
					{#if drift.deleted.length > 0}
						<h3>Deleted ({drift.deleted.length})</h3>
						<ul class="file-list mono">
							{#each drift.deleted as path (path)}
								<li>{path}</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}

			{#if scannedFiles.length > 0}
				<button
					type="button"
					class="drawer-trigger mono tabular"
					data-tone="warn"
					popovertarget="pntr-health-scanned"
					title={scannedSummaryTitle}
				>
					<span aria-hidden="true">⚠</span>
					{scannedFiles.length} scanned
				</button>
				<div
					id="pntr-health-scanned"
					class="drawer-popover"
					popover="auto"
					style:--popover-bottom={popoverBottomOffset}
					onbeforetoggle={handlePopoverBeforeToggle}
					aria-label={scannedSummaryTitle}
				>
					<p class="popover-title mono">{scannedSummaryTitle}</p>
					<ul class="file-list mono">
						{#each scannedFiles as file (file.path)}
							<li>
								{file.path} ({file.scanned_pages.length}/{file.page_count} empty
								{#if file.scanned_pages.length > 0}
									— p.{file.scanned_pages.slice(0, 12).join(', p.')}{file.scanned_pages.length > 12
										? ', …'
										: ''}
								{/if})
							</li>
						{/each}
					</ul>
				</div>
			{/if}

			{#if errorFiles.length > 0}
				<button
					type="button"
					class="drawer-trigger mono tabular"
					data-tone="error"
					popovertarget="pntr-health-errors"
					title={errorSummaryTitle}
				>
					<span aria-hidden="true">⚠</span>
					{errorFiles.length} error{errorFiles.length === 1 ? '' : 's'}
				</button>
				<div
					id="pntr-health-errors"
					class="drawer-popover"
					popover="auto"
					style:--popover-bottom={popoverBottomOffset}
					onbeforetoggle={handlePopoverBeforeToggle}
					aria-label={errorSummaryTitle}
				>
					<p class="popover-title mono">{errorSummaryTitle}</p>
					<ul class="file-list mono">
						{#each errorFiles as file (file.path)}
							<li>
								<span>{file.path}</span>{#if file.error}<span class="error-reason">
										— {file.error}
									</span>{/if}
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</div>

		<ul class="footer-shortcuts mono" aria-label="Keyboard shortcuts">
			<li><kbd class="keycap">/</kbd><span>Search</span></li>
			<li><kbd class="keycap">↑</kbd><kbd class="keycap">↓</kbd><span>Select</span></li>
			<li><kbd class="keycap">↵</kbd><span>Open</span></li>
			<li><kbd class="keycap">C</kbd><span>Copy</span></li>
		</ul>
	</div>
</footer>

<style>
	.status-footer {
		display: grid;
		gap: var(--space-2);
		position: relative;
		z-index: var(--z-sticky);
	}

	.footer-mismatch {
		font-size: var(--text-base);
	}

	.footer-cmd {
		flex-shrink: 0;
	}

	.footer-bar {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2) var(--space-3);
		padding-block: var(--space-1-5);
		padding-inline: var(--space-3);
		border-radius: var(--radius-md);
		background-color: var(--surface);
		min-block-size: 2.25rem;
	}

	.footer-telemetry {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-1-5) var(--space-2-5);
		min-inline-size: 0;
	}

	.footer-stats {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-1-5);
		font-size: var(--text-xs);
		color: var(--fg-muted);
		white-space: nowrap;
	}

	.stat-inline {
		display: inline-flex;
		align-items: baseline;
		gap: var(--space-1);
	}

	.stat-inline dd {
		font-weight: 700;
		color: var(--fg);
	}

	.sep {
		color: var(--border-strong);
	}

	.divider {
		inline-size: 1px;
		block-size: 0.9rem;
		background-color: var(--border-strong);
		display: none;
	}

	.model-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1-5);
		font-size: var(--text-xs);
		white-space: nowrap;
		min-inline-size: 0;
	}

	.model-name {
		color: var(--fg);
		font-weight: 600;
	}

	.model-state {
		color: var(--fg-muted);
	}

	.status-dot {
		inline-size: var(--space-2);
		block-size: var(--space-2);
		border-radius: var(--radius-pill);
		background-color: var(--fg-muted);
		flex-shrink: 0;
	}

	.status-dot[data-state='ready'] {
		background-color: var(--status-ok);
	}

	.status-dot[data-state='warming-up'] {
		background-color: var(--status-warn);
		animation: pulse 1.2s ease-in-out infinite;
	}

	.status-dot[data-state='unsupported'] {
		background-color: var(--status-warn);
	}

	.status-dot[data-state='error'] {
		background-color: var(--status-error);
	}

	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.35;
		}
	}

	.mini-progress {
		inline-size: 3.5rem;
		block-size: 0.35rem;
		appearance: none;
		border: 0;
		border-radius: var(--radius-pill);
		overflow: hidden;
		background-color: var(--surface-control);
	}

	.mini-progress::-webkit-progress-bar {
		background-color: var(--surface-control);
	}

	.mini-progress::-webkit-progress-value {
		background-color: var(--accent);
	}

	.mini-progress::-moz-progress-bar {
		background-color: var(--accent);
	}

	/* Compact inline warning pills with native Popover API drawers */
	.drawer-trigger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-block-size: 1.5rem;
		padding-block: var(--space-0-5);
		padding-inline: var(--space-2);
		border-radius: var(--radius-pill);
		font-size: var(--text-xs);
		font-weight: 600;
		line-height: 1.25;
		white-space: nowrap;
		color: var(--status-warn);
		background-color: color-mix(in oklch, var(--status-warn) 15%, transparent);
		border: 1px solid color-mix(in oklch, var(--status-warn) 35%, transparent);
		transition: background-color var(--dur-fast) var(--ease-snappy);
	}

	.drawer-trigger:hover {
		background-color: color-mix(in oklch, var(--status-warn) 24%, transparent);
	}

	.drawer-trigger[data-tone='error'] {
		color: var(--status-error);
		background-color: color-mix(in oklch, var(--status-error) 15%, transparent);
		border-color: color-mix(in oklch, var(--status-error) 35%, transparent);
	}

	.drawer-trigger[data-tone='error']:hover {
		background-color: color-mix(in oklch, var(--status-error) 24%, transparent);
	}

	.drawer-popover {
		position: fixed;
		inset: auto;
		inset-block-end: var(--popover-bottom, 3.5rem);
		inset-inline-start: max(var(--space-3), calc((100vw - 92rem) / 2 + var(--space-3)));
		inline-size: min(28rem, calc(100vw - 2 * var(--space-3)));
		max-block-size: min(60dvh, 26rem);
		overflow-y: auto;
		margin: 0;
		padding: var(--space-3);
		border-radius: var(--radius-md);
		background-color: var(--surface);
		border: 1px solid var(--border-strong);
		color: var(--fg);
	}

	.drawer-popover:popover-open {
		display: grid;
		gap: var(--space-2);
	}

	.popover-title {
		font-size: var(--text-xs);
		font-weight: 600;
		color: var(--fg);
	}

	.drawer-popover h3 {
		font-size: var(--text-xs);
		color: var(--fg-muted);
	}

	.file-list {
		display: grid;
		gap: var(--space-1);
		font-size: var(--text-xs);
		color: var(--fg-muted);
		max-block-size: 11rem;
		overflow-y: auto;
	}

	.file-list li {
		overflow-wrap: anywhere;
	}

	.error-reason {
		color: var(--status-error);
	}

	.popover-reload {
		justify-self: start;
	}

	.footer-shortcuts {
		display: none;
		align-items: center;
		gap: var(--space-2-5);
		font-size: var(--text-xs);
		color: var(--fg-muted);
		white-space: nowrap;
	}

	.footer-shortcuts li {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
	}

	@media (min-width: 44rem) {
		.footer-bar {
			flex-wrap: nowrap;
		}

		.footer-telemetry {
			flex-wrap: nowrap;
		}

		.divider {
			display: inline-block;
		}
	}

	@media (min-width: 68rem) {
		.footer-shortcuts {
			display: inline-flex;
			flex-shrink: 0;
		}
	}
</style>
