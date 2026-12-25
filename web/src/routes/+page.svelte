<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		Bm25Index,
		createBlobUrlManager,
		detectDrift,
		detectSearchMode,
		EmbedClient,
		extractSubjects,
		loadFromDirectoryHandle,
		loadFromFileList,
		mergeHybridRrf,
		parsePointer,
		searchRegex,
		searchVectors,
		splitHighlights,
		type DriftReport,
		type EmbedDevice,
		type EmbedProgressEvent,
		type LoadedFolder,
		type ParsedPointer,
		type ParsedPointerOk,
		type ResolvedSearchMode,
		type SearchHit,
		type SearchMode
	} from '#lib';

	type AppState = 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index' | 'loaded';
	type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';

	interface WindowWithPicker extends Window {
		showDirectoryPicker?: (options?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
	}

	const INDEX_COMMAND = 'uvx --from ./indexer pointer index <folder>';
	const SEARCH_PLACEHOLDER = 'Search text, "exact phrase", or /regex/ (press / to focus)';
	const DEFAULT_SEARCH_LIMIT = 50;

	let folder = $state<LoadedFolder | null>(null);
	let folderError = $state<string | null>(null);
	let parsedPointer = $state<ParsedPointer | null>(null);
	let drift = $state<DriftReport | null>(null);

	let query = $state('');
	let selectedMode = $state<SearchMode>('auto');
	let selectedSubject = $state<string | null>(null);

	let hits = $state<SearchHit[]>([]);
	let totalMatches = $state(0);
	let searchError = $state<string | null>(null);
	let searchMs = $state<number | null>(null);
	let activeMode = $state<ResolvedSearchMode>('lexical');
	let isEmbeddingQuery = $state(false);

	let semanticState = $state<SemanticState>('idle');
	let semanticDevice = $state<EmbedDevice | null>(null);
	let semanticProgress = $state<number | null>(null);
	let semanticStatusText = $state('');
	let semanticError = $state<string | null>(null);

	let copiedKey = $state<string | null>(null);
	let commandCopied = $state(false);

	let searchInputEl = $state<HTMLInputElement | null>(null);
	let fileInputEl = $state<HTMLInputElement | null>(null);

	let bm25Index: Bm25Index | null = null;
	let embedClient: EmbedClient | null = null;
	let blobUrls = createBlobUrlManager();
	let searchSeq = 0;
	let copyTimer: ReturnType<typeof setTimeout> | null = null;
	let cmdCopyTimer: ReturnType<typeof setTimeout> | null = null;

	const supportsDirectoryPicker = $derived(
		typeof window !== 'undefined' &&
			typeof (window as WindowWithPicker).showDirectoryPicker === 'function'
	);

	const loadedIndex = $derived<ParsedPointerOk | null>(
		parsedPointer?.status === 'ok' ? parsedPointer : null
	);

	const pdfMap = $derived.by(() => {
		const map: Record<string, File> = {};
		if (folder) {
			for (const pdf of folder.pdfs) {
				map[pdf.path] = pdf.file;
			}
		}
		return map;
	});

	const appState = $derived.by<AppState>(() => {
		if (!folder) return 'empty';
		if (!folder.pointerFile || !parsedPointer) return 'missing-index';
		if (parsedPointer.status === 'schema_mismatch') return 'schema-mismatch';
		if (parsedPointer.status === 'invalid') return 'invalid-index';
		return 'loaded';
	});

	const subjects = $derived(loadedIndex ? extractSubjects(loadedIndex.payload.files) : []);

	const scannedFiles = $derived(
		loadedIndex
			? loadedIndex.payload.files.filter(
					(file) => file.status === 'scanned' || file.status === 'partial_scanned'
				)
			: []
	);

	const errorFiles = $derived(
		loadedIndex ? loadedIndex.payload.files.filter((file) => file.status === 'error') : []
	);

	const driftCount = $derived(
		drift ? drift.added.length + drift.modified.length + drift.deleted.length : 0
	);

	const modelMismatch = $derived(loadedIndex !== null && !loadedIndex.modelSupported);

	const semanticAvailable = $derived(
		loadedIndex !== null &&
			loadedIndex.modelSupported &&
			(semanticState === 'ready' || semanticState === 'warming-up')
	);

	const detectedMode = $derived(
		detectSearchMode(query, loadedIndex !== null && loadedIndex.modelSupported)
	);

	const modeBadgeText = $derived.by(() => {
		if (selectedMode === 'auto') {
			return `AUTO: ${detectedMode.toUpperCase()}`;
		}
		return selectedMode.toUpperCase();
	});

	const indexCommand = $derived(
		folder?.name ? `uvx --from ./indexer pointer index "${folder.name}"` : INDEX_COMMAND
	);

	const webkitDirAttrs = { webkitdirectory: '' } as Record<string, string>;

	function cleanupResources(): void {
		searchSeq += 1;
		bm25Index = null;
		blobUrls.revokeAll();
		blobUrls = createBlobUrlManager();
		if (embedClient) {
			embedClient.dispose();
			embedClient = null;
		}
		semanticState = 'idle';
		semanticDevice = null;
		semanticProgress = null;
		semanticStatusText = '';
		semanticError = null;
		isEmbeddingQuery = false;
	}

	onDestroy(() => {
		cleanupResources();
		if (copyTimer) clearTimeout(copyTimer);
		if (cmdCopyTimer) clearTimeout(cmdCopyTimer);
	});

	function startSemanticWorker(index: ParsedPointerOk): void {
		if (!index.modelSupported || !index.modelSpec) {
			semanticState = 'unsupported';
			semanticStatusText = `Unsupported model "${index.header.model.id}". Semantic search disabled; regex and lexical remain active.`;
			return;
		}

		const client = new EmbedClient();
		embedClient = client;
		semanticState = 'warming-up';
		semanticProgress = 0;
		semanticStatusText = `Loading ${index.modelSpec.id}...`;
		semanticError = null;

		client.onProgress((event: EmbedProgressEvent) => {
			if (embedClient !== client) return;
			if (typeof event.progress === 'number') {
				semanticProgress = Math.round(event.progress);
			}
			const fileLabel = event.file ? ` (${event.file})` : '';
			semanticStatusText = `${event.status}${fileLabel}`;
		});

		void client
			.init(index.modelSpec)
			.then((device) => {
				if (embedClient !== client) return;
				semanticState = 'ready';
				semanticDevice = device;
				semanticProgress = 100;
				semanticStatusText = `Ready (${device})`;
				void runSearch();
			})
			.catch((err: unknown) => {
				if (embedClient !== client) return;
				if (err instanceof DOMException && err.name === 'AbortError') return;
				semanticState = 'error';
				semanticError = err instanceof Error ? err.message : String(err);
				semanticStatusText = `Semantic unavailable: ${semanticError}`;
			});
	}

	async function applyLoadedFolder(nextFolder: LoadedFolder): Promise<void> {
		cleanupResources();
		folder = nextFolder;
		folderError = null;
		parsedPointer = null;
		drift = null;
		selectedSubject = null;
		hits = [];
		totalMatches = 0;
		searchError = null;
		searchMs = null;

		if (!nextFolder.pointerFile) {
			return;
		}

		const buffer = await nextFolder.pointerFile.arrayBuffer();
		const parsed = await parsePointer(buffer);
		parsedPointer = parsed;

		if (parsed.status !== 'ok') {
			return;
		}

		bm25Index = new Bm25Index(parsed.payload);

		if (!parsed.modelSupported && selectedMode === 'hybrid') {
			selectedMode = 'auto';
		}

		startSemanticWorker(parsed);
		void runSearch();

		try {
			drift = await detectDrift(nextFolder, parsed.payload);
		} catch (err) {
			folderError = `Failed to check folder drift: ${err instanceof Error ? err.message : String(err)}`;
		}
	}

	async function handleDirectoryPicker(): Promise<void> {
		const picker = (window as WindowWithPicker).showDirectoryPicker;
		if (!picker) {
			fileInputEl?.click();
			return;
		}
		try {
			folderError = null;
			const handle = await picker({ mode: 'read' });
			const loaded = await loadFromDirectoryHandle(handle);
			await applyLoadedFolder(loaded);
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			folderError = err instanceof Error ? err.message : String(err);
		}
	}

	async function handleFileInputChange(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		if (!input.files || input.files.length === 0) return;
		try {
			folderError = null;
			const loaded = loadFromFileList(input.files);
			await applyLoadedFolder(loaded);
		} catch (err) {
			folderError = err instanceof Error ? err.message : String(err);
		} finally {
			input.value = '';
		}
	}

	async function runSearch(): Promise<void> {
		const seq = ++searchSeq;
		const index = loadedIndex;
		const trimmed = query.trim();

		if (!index || trimmed === '') {
			hits = [];
			totalMatches = 0;
			searchError = null;
			searchMs = null;
			isEmbeddingQuery = false;
			activeMode = selectedMode === 'auto' ? 'lexical' : selectedMode;
			return;
		}

		const t0 = performance.now();
		const targetMode: ResolvedSearchMode =
			selectedMode === 'auto'
				? detectSearchMode(trimmed, index.modelSupported)
				: selectedMode === 'hybrid' && !index.modelSupported
					? 'lexical'
					: selectedMode;

		activeMode = targetMode;

		if (targetMode === 'regex') {
			isEmbeddingQuery = false;
			const res = searchRegex(index.payload, trimmed, {
				subject: selectedSubject,
				limit: DEFAULT_SEARCH_LIMIT
			});
			if (seq !== searchSeq) return;
			hits = res.hits;
			totalMatches = res.totalMatches;
			searchError = res.error;
			searchMs = performance.now() - t0;
			return;
		}

		const lexicalRes = bm25Index
			? bm25Index.search(trimmed, {
					subject: selectedSubject,
					limit: DEFAULT_SEARCH_LIMIT
				})
			: { mode: 'lexical' as const, hits: [], totalMatches: 0, error: null };

		if (seq !== searchSeq) return;
		hits = lexicalRes.hits;
		totalMatches = lexicalRes.totalMatches;
		searchError = lexicalRes.error;
		searchMs = performance.now() - t0;

		if (targetMode !== 'hybrid' || !embedClient || semanticState !== 'ready') {
			isEmbeddingQuery = false;
			return;
		}

		isEmbeddingQuery = true;
		try {
			const { vector } = await embedClient.embed(trimmed);
			if (seq !== searchSeq) return;
			const semanticRes = searchVectors(index, vector, {
				subject: selectedSubject,
				limit: DEFAULT_SEARCH_LIMIT
			});
			const merged = mergeHybridRrf(lexicalRes, semanticRes, {
				limit: DEFAULT_SEARCH_LIMIT
			});
			hits = merged.hits;
			totalMatches = merged.totalMatches;
			searchError = merged.error;
			searchMs = performance.now() - t0;
		} catch (err) {
			if (seq !== searchSeq) return;
			if (err instanceof DOMException && err.name === 'AbortError') return;
			searchError = `Semantic search failed (showing lexical results): ${
				err instanceof Error ? err.message : String(err)
			}`;
		} finally {
			if (seq === searchSeq) {
				isEmbeddingQuery = false;
			}
		}
	}

	function handleQueryInput(event: Event): void {
		query = (event.currentTarget as HTMLInputElement).value;
		void runSearch();
	}

	function setMode(mode: SearchMode): void {
		selectedMode = mode;
		void runSearch();
	}

	function setSubject(subject: string | null): void {
		selectedSubject = subject;
		void runSearch();
	}

	function openPdfHit(hit: SearchHit): void {
		if (!Object.hasOwn(pdfMap, hit.path)) return;
		const file = pdfMap[hit.path];
		const url = blobUrls.getUrl(file, hit.path, hit.pageNum);
		window.open(url, '_blank', 'noopener,noreferrer');
	}

	async function copyReference(hit: SearchHit): Promise<void> {
		const ref = `${hit.fileName} p.${hit.pageNum}`;
		try {
			await navigator.clipboard.writeText(ref);
			copiedKey = `${hit.fileIdx}:${hit.pageNum}`;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copiedKey = null;
			}, 1500);
		} catch {
			// Clipboard API may be denied in non-secure contexts.
		}
	}

	async function copyCommand(): Promise<void> {
		try {
			await navigator.clipboard.writeText(indexCommand);
			commandCopied = true;
			if (cmdCopyTimer) clearTimeout(cmdCopyTimer);
			cmdCopyTimer = setTimeout(() => {
				commandCopied = false;
			}, 1500);
		} catch {
			// Clipboard API may be denied in non-secure contexts.
		}
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key !== '/') return;
		const target = event.target as HTMLElement | null;
		const tag = target?.tagName.toLowerCase();
		if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
			return;
		}
		if (appState === 'loaded' && searchInputEl) {
			event.preventDefault();
			searchInputEl.focus();
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<main data-state={appState} data-model-mismatch={modelMismatch ? 'true' : undefined}>
	<header>
		<h1>Pointer</h1>
		<p>Local-first PDF search for university subject folders.</p>

		<div>
			{#if supportsDirectoryPicker}
				<button type="button" onclick={() => void handleDirectoryPicker()}>
					{folder ? 'Change folder' : 'Open folder'}
				</button>
			{/if}
			<label for="folder-input">
				{supportsDirectoryPicker ? 'Or choose folder (fallback)' : 'Choose folder'}
			</label>
			<input
				id="folder-input"
				bind:this={fileInputEl}
				type="file"
				multiple
				onchange={(e) => void handleFileInputChange(e)}
				{...webkitDirAttrs}
			/>
		</div>

		{#if folderError}
			<p role="alert">{folderError}</p>
		{/if}
	</header>

	{#if appState === 'empty'}
		<section aria-label="Getting started">
			<h2>No folder loaded</h2>
			<p>Select a folder containing PDFs and a <code>.pointer</code> index.</p>
			<p>
				First time indexing? Run:
				<code>{INDEX_COMMAND}</code>
				<button type="button" onclick={() => void copyCommand()}>
					{commandCopied ? 'Copied' : 'Copy command'}
				</button>
			</p>
		</section>
	{:else if appState === 'missing-index' && folder}
		<section aria-label="Missing index">
			<h2>Missing .pointer index</h2>
			<p>
				Folder <strong>{folder.name || '(selected folder)'}</strong> contains
				<strong>{folder.pdfs.length}</strong> PDF file{folder.pdfs.length === 1 ? '' : 's'}, but no
				<code>.pointer</code> file was found at its root.
			</p>
			<p>
				Index it offline with:
				<code>{indexCommand}</code>
				<button type="button" onclick={() => void copyCommand()}>
					{commandCopied ? 'Copied' : 'Copy command'}
				</button>
			</p>
		</section>
	{:else if appState === 'schema-mismatch' && parsedPointer?.status === 'schema_mismatch'}
		<section role="alert" aria-label="Schema mismatch">
			<h2>Incompatible index version</h2>
			<p>{parsedPointer.reason}</p>
			<p>
				Rebuild the index with:
				<code>{indexCommand}</code>
				<button type="button" onclick={() => void copyCommand()}>
					{commandCopied ? 'Copied' : 'Copy command'}
				</button>
			</p>
		</section>
	{:else if appState === 'invalid-index' && parsedPointer?.status === 'invalid'}
		<section role="alert" aria-label="Invalid index">
			<h2>Could not read .pointer index</h2>
			<p>{parsedPointer.reason}</p>
			<p>
				Rebuild the index with:
				<code>{indexCommand}</code>
				<button type="button" onclick={() => void copyCommand()}>
					{commandCopied ? 'Copied' : 'Copy command'}
				</button>
			</p>
		</section>
	{:else if appState === 'loaded' && loadedIndex && folder}
		<section aria-label="Index health and status" data-semantic-state={semanticState}>
			<h2>Status &amp; Health</h2>
			<dl>
				<dt>Folder</dt>
				<dd>{folder.name || '(selected folder)'}</dd>
				<dt>Indexed PDFs</dt>
				<dd>{loadedIndex.header.stats.file_count}</dd>
				<dt>Pages</dt>
				<dd>{loadedIndex.header.stats.page_count}</dd>
				<dt>Chunks</dt>
				<dd>{loadedIndex.header.stats.chunk_count}</dd>
				<dt>Model</dt>
				<dd>
					{loadedIndex.header.model.id}
					{#if semanticState === 'warming-up'}
						<span> — warming up</span>
						{#if semanticProgress !== null}
							<progress max="100" value={semanticProgress}>{semanticProgress}%</progress>
						{/if}
						<small>{semanticStatusText}</small>
					{:else if semanticState === 'ready'}
						<span> — ready ({semanticDevice})</span>
					{:else if semanticState === 'unsupported'}
						<span> — unsupported (regex &amp; lexical active)</span>
					{:else if semanticState === 'error'}
						<span> — unavailable ({semanticError})</span>
					{/if}
				</dd>
			</dl>

			{#if modelMismatch}
				<p role="status">
					Model <code>{loadedIndex.header.model.id}</code> is not supported by this reader. Semantic
					mode is disabled; regex and lexical search remain active. Re-index with:
					<code>{indexCommand}</code>
					<button type="button" onclick={() => void copyCommand()}>
						{commandCopied ? 'Copied' : 'Copy command'}
					</button>
				</p>
			{/if}

			{#if drift && driftCount > 0}
				<details>
					<summary>
						Drift warning: {drift.added.length} added, {drift.modified.length} modified,
						{drift.deleted.length} deleted
					</summary>
					<p>
						Re-index to update:
						<code>{indexCommand}</code>
						<button type="button" onclick={() => void copyCommand()}>
							{commandCopied ? 'Copied' : 'Copy command'}
						</button>
					</p>
					{#if drift.added.length > 0}
						<h3>Added ({drift.added.length})</h3>
						<ul>
							{#each drift.added as path (path)}
								<li>{path}</li>
							{/each}
						</ul>
					{/if}
					{#if drift.modified.length > 0}
						<h3>Modified ({drift.modified.length})</h3>
						<ul>
							{#each drift.modified as path (path)}
								<li>{path}</li>
							{/each}
						</ul>
					{/if}
					{#if drift.deleted.length > 0}
						<h3>Deleted ({drift.deleted.length})</h3>
						<ul>
							{#each drift.deleted as path (path)}
								<li>{path}</li>
							{/each}
						</ul>
					{/if}
				</details>
			{/if}

			{#if scannedFiles.length > 0}
				<details>
					<summary>
						Scanned PDFs warning: {scannedFiles.length} file{scannedFiles.length === 1 ? '' : 's'} with
						image-only pages
					</summary>
					<ul>
						{#each scannedFiles as file (file.path)}
							<li>
								{file.path} ({file.status}: {file.scanned_pages.length}/{file.page_count} empty pages
								{#if file.scanned_pages.length > 0}
									— p.{file.scanned_pages.slice(0, 12).join(', p.')}{file.scanned_pages.length > 12
										? ', ...'
										: ''}
								{/if})
							</li>
						{/each}
					</ul>
				</details>
			{/if}

			{#if errorFiles.length > 0}
				<details>
					<summary>
						Extraction errors: {errorFiles.length} file{errorFiles.length === 1 ? '' : 's'}
					</summary>
					<ul>
						{#each errorFiles as file (file.path)}
							<li>{file.path}</li>
						{/each}
					</ul>
				</details>
			{/if}
		</section>

		<search aria-label="Search documents">
			<form
				onsubmit={(e) => {
					e.preventDefault();
					void runSearch();
				}}
			>
				<label for="search-input">Search</label>
				<input
					id="search-input"
					bind:this={searchInputEl}
					type="search"
					placeholder={SEARCH_PLACEHOLDER}
					value={query}
					oninput={handleQueryInput}
				/>
				<output aria-live="polite" data-mode={activeMode}>
					{modeBadgeText}
					{#if isEmbeddingQuery}
						<span> (embedding…)</span>
					{/if}
				</output>

				<fieldset>
					<legend>Search mode</legend>
					<button
						type="button"
						aria-pressed={selectedMode === 'auto'}
						onclick={() => setMode('auto')}
					>
						Auto
					</button>
					<button
						type="button"
						aria-pressed={selectedMode === 'hybrid'}
						disabled={!loadedIndex.modelSupported}
						title={loadedIndex.modelSupported
							? 'Hybrid lexical + semantic search'
							: 'Disabled because the index model is unsupported'}
						onclick={() => setMode('hybrid')}
					>
						Hybrid
					</button>
					<button
						type="button"
						aria-pressed={selectedMode === 'lexical'}
						onclick={() => setMode('lexical')}
					>
						Lexical
					</button>
					<button
						type="button"
						aria-pressed={selectedMode === 'regex'}
						onclick={() => setMode('regex')}
					>
						Regex
					</button>
				</fieldset>
			</form>
		</search>

		{#if subjects.length > 0}
			<fieldset aria-label="Subject filter">
				<legend>Subjects</legend>
				<button
					type="button"
					aria-pressed={selectedSubject === null}
					onclick={() => setSubject(null)}
				>
					All
				</button>
				{#each subjects as subject (subject)}
					<button
						type="button"
						aria-pressed={selectedSubject === subject}
						onclick={() => setSubject(subject)}
					>
						{subject}
					</button>
				{/each}
			</fieldset>
		{/if}

		<section aria-label="Search results">
			<h2>Results</h2>
			{#if searchError}
				<p role="alert">{searchError}</p>
			{/if}

			{#if query.trim() === ''}
				<p>
					Type a query to search across {loadedIndex.header.stats.page_count} indexed pages.
					{#if semanticAvailable && semanticState === 'warming-up'}
						Regex and lexical search are ready while the semantic model loads.
					{/if}
				</p>
			{:else}
				<output aria-live="polite">
					{totalMatches} match{totalMatches === 1 ? '' : 'es'}
					{#if hits.length < totalMatches}
						(showing top {hits.length})
					{/if}
					{#if searchMs !== null}
						in {searchMs.toFixed(1)} ms
					{/if}
					— mode: {activeMode}
				</output>

				{#if hits.length === 0 && !searchError}
					<p>No matches found.</p>
				{:else}
					<ol>
						{#each hits as hit (`${hit.fileIdx}:${hit.pageNum}`)}
							<li>
								<article>
									<header>
										<strong>{hit.fileName}</strong>
										<span>[{hit.subject}]</span>
										<span>p.{hit.pageNum}</span>
										<span>({hit.sources.join(' + ')})</span>
									</header>
									<p>
										{#each splitHighlights(hit.snippet, hit.highlights) as seg, idx (idx)}
											{#if seg.mark}<mark>{seg.text}</mark>{:else}{seg.text}{/if}
										{/each}
									</p>
									<footer>
										<button
											type="button"
											disabled={!Object.hasOwn(pdfMap, hit.path)}
											title={Object.hasOwn(pdfMap, hit.path)
												? `Open ${hit.path} at page ${hit.pageNum}`
												: 'PDF missing from folder'}
											onclick={() => openPdfHit(hit)}
										>
											Open PDF
										</button>
										<button type="button" onclick={() => void copyReference(hit)}>
											{copiedKey === `${hit.fileIdx}:${hit.pageNum}`
												? 'Copied'
												: `Copy "${hit.fileName} p.${hit.pageNum}"`}
										</button>
									</footer>
								</article>
							</li>
						{/each}
					</ol>
				{/if}
			{/if}
		</section>
	{/if}
</main>
