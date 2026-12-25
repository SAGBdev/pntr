<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		Bm25Index,
		clearLastFolderHandle,
		createBlobUrlManager,
		detectDrift,
		detectSearchMode,
		EmbedClient,
		extractSubjects,
		loadFromDirectoryHandle,
		loadFromFileList,
		loadLastFolderHandle,
		mergeHybridRrf,
		parsePointer,
		saveLastFolderHandle,
		searchRegex,
		searchVectors,
		splitHighlights,
		verifyReadPermission,
		type DriftReport,
		type EmbedDevice,
		type EmbedProgressEvent,
		type LoadedFolder,
		type PageArea,
		type ParsedPointer,
		type ParsedPointerOk,
		type ResolvedSearchMode,
		type SavedFolderEntry,
		type SearchHit,
		type SearchMode
	} from '#lib';

	type AppState = 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index' | 'loaded';
	type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';
	type MatchKind = 'regex' | 'lexical' | 'semantic' | 'hybrid';

	interface WindowWithPicker extends Window {
		showDirectoryPicker?: (options?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
	}

	const INDEX_COMMAND = 'uvx --from ./indexer pointer index <folder>';
	const SEARCH_PLACEHOLDER = 'Search text, "exact phrase", or /regex/ (press / to focus)';
	const DEFAULT_SEARCH_LIMIT = 50;
	const SEMANTIC_CANDIDATE_LIMIT = 25;
	const SEMANTIC_MIN_SCORE = 0.79;
	const SEMANTIC_MAX_DROP = 0.08;
	const HYBRID_LEXICAL_WEIGHT = 1.4;
	const SEMANTIC_DEBOUNCE_MS = 300;

	let folder = $state<LoadedFolder | null>(null);
	let savedFolder = $state<SavedFolderEntry | null>(null);
	let isReopeningFolder = $state(false);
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
	let isPendingSemantic = $state(false);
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
	let semanticDebounceTimer: ReturnType<typeof setTimeout> | null = null;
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
			return `AUTO → ${detectedMode.toUpperCase()}`;
		}
		return selectedMode.toUpperCase();
	});

	const modeDescription = $derived.by(() => {
		if (selectedMode === 'auto') {
			return 'Auto picks Regex, Lexical, or Hybrid (Lexical + ONNX) from your query.';
		}
		if (selectedMode === 'hybrid') {
			return 'Hybrid combines instant lexical word matching with the local ONNX semantic model.';
		}
		if (selectedMode === 'lexical') {
			return 'Lexical runs instant accent-folded BM25 word and "exact phrase" search (no ONNX).';
		}
		return 'Regex matches regular expressions directly against raw extracted page text.';
	});

	const indexCommand = $derived(
		folder?.name ? `uvx --from ./indexer pointer index "${folder.name}"` : INDEX_COMMAND
	);

	const webkitDirAttrs = { webkitdirectory: '' } as Record<string, string>;

	const displayHits = $derived(
		hits.map((hit) => ({
			hit,
			matchKind: getMatchKind(hit),
			matchLabel: getMatchLabel(hit)
		}))
	);

	const hitBreakdown = $derived.by(() => {
		let hybrid = 0;
		let lexical = 0;
		let semantic = 0;
		let regex = 0;
		for (const hit of hits) {
			const kind = getMatchKind(hit);
			if (kind === 'hybrid') hybrid++;
			else if (kind === 'lexical') lexical++;
			else if (kind === 'semantic') semantic++;
			else regex++;
		}
		const parts: string[] = [];
		if (hybrid > 0) parts.push(`${hybrid} lexical + semantic`);
		if (lexical > 0) parts.push(`${lexical} lexical`);
		if (semantic > 0) parts.push(`${semantic} semantic`);
		if (regex > 0) parts.push(`${regex} regex`);
		return parts.join(', ');
	});

	function formatPageArea(area: PageArea): string {
		if (area === 'top') return 'Top';
		if (area === 'middle') return 'Middle';
		return 'Bottom';
	}

	function getMatchKind(hit: SearchHit): MatchKind {
		if (hit.sources.includes('regex')) return 'regex';
		const hasLexical = hit.sources.includes('lexical');
		const hasSemantic = hit.sources.includes('semantic');
		if (hasLexical && hasSemantic) return 'hybrid';
		if (hasSemantic) return 'semantic';
		return 'lexical';
	}

	function getMatchLabel(hit: SearchHit): string {
		const kind = getMatchKind(hit);
		const pct =
			typeof hit.semanticScore === 'number' && Number.isFinite(hit.semanticScore)
				? ` (${Math.round(hit.semanticScore * 100)}%)`
				: '';
		if (kind === 'regex') return 'REGEX';
		if (kind === 'hybrid') return `LEXICAL + SEMANTIC${pct}`;
		if (kind === 'semantic') return `SEMANTIC · ONNX${pct}`;
		return 'LEXICAL';
	}

	function clearSemanticDebounce(): void {
		if (semanticDebounceTimer) {
			clearTimeout(semanticDebounceTimer);
			semanticDebounceTimer = null;
		}
		isPendingSemantic = false;
	}

	function cleanupResources(): void {
		clearSemanticDebounce();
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
		isPendingSemantic = false;
		isEmbeddingQuery = false;
	}

	onMount(() => {
		if (!supportsDirectoryPicker) return;
		void (async () => {
			const saved = await loadLastFolderHandle();
			if (!saved || folder) return;
			savedFolder = saved;
			const perm = await verifyReadPermission(saved.handle, false);
			if (perm === 'granted' && !folder) {
				await reopenSavedFolder(false);
			}
		})();
	});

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
			const persisted = await saveLastFolderHandle(handle);
			if (persisted) {
				savedFolder = { handle, name: handle.name || loaded.name, savedAt: Date.now() };
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			folderError = err instanceof Error ? err.message : String(err);
		}
	}

	async function reopenSavedFolder(requestPermission: boolean): Promise<void> {
		const target = savedFolder;
		if (!target) return;
		isReopeningFolder = true;
		folderError = null;
		try {
			const perm = await verifyReadPermission(target.handle, requestPermission);
			if (perm !== 'granted') {
				if (requestPermission) {
					folderError = `Permission to read "${target.name || 'saved folder'}" was not granted.`;
				}
				return;
			}
			const loaded = await loadFromDirectoryHandle(target.handle);
			await applyLoadedFolder(loaded);
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (err instanceof DOMException && err.name === 'NotFoundError') {
				const missingName = target.name || 'saved folder';
				await clearLastFolderHandle();
				savedFolder = null;
				folderError = `Saved folder "${missingName}" could not be found. It may have been moved or deleted.`;
				return;
			}
			folderError = err instanceof Error ? err.message : String(err);
		} finally {
			isReopeningFolder = false;
		}
	}

	async function forgetSavedFolder(): Promise<void> {
		await clearLastFolderHandle();
		savedFolder = null;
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

	async function runSearch(options?: { debounceSemantic?: boolean }): Promise<void> {
		clearSemanticDebounce();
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
		const lexicalMs = performance.now() - t0;
		hits = lexicalRes.hits;
		totalMatches = lexicalRes.totalMatches;
		searchError = lexicalRes.error;
		searchMs = lexicalMs;

		if (targetMode !== 'hybrid' || !embedClient || semanticState !== 'ready') {
			isEmbeddingQuery = false;
			return;
		}

		const executeSemanticMerge = async (): Promise<void> => {
			if (seq !== searchSeq || !embedClient || semanticState !== 'ready') return;
			isPendingSemantic = false;
			isEmbeddingQuery = true;
			const semanticStart = performance.now();
			try {
				const { vector } = await embedClient.embed(trimmed);
				if (seq !== searchSeq) return;
				const semanticRes = searchVectors(index, vector, {
					subject: selectedSubject,
					limit: SEMANTIC_CANDIDATE_LIMIT,
					minScore: SEMANTIC_MIN_SCORE,
					maxScoreDrop: SEMANTIC_MAX_DROP
				});
				const merged = mergeHybridRrf(lexicalRes, semanticRes, {
					limit: DEFAULT_SEARCH_LIMIT,
					lexicalWeight: HYBRID_LEXICAL_WEIGHT,
					semanticWeight: 1
				});
				hits = merged.hits;
				totalMatches = merged.totalMatches;
				searchError = merged.error;
				searchMs = lexicalMs + (performance.now() - semanticStart);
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
		};

		if (options?.debounceSemantic) {
			isEmbeddingQuery = false;
			isPendingSemantic = true;
			semanticDebounceTimer = setTimeout(() => {
				semanticDebounceTimer = null;
				isPendingSemantic = false;
				void executeSemanticMerge();
			}, SEMANTIC_DEBOUNCE_MS);
			return;
		}

		await executeSemanticMerge();
	}

	function handleQueryInput(event: Event): void {
		query = (event.currentTarget as HTMLInputElement).value;
		void runSearch({ debounceSemantic: true });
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
		const url = blobUrls.getUrl(file, hit.path, hit.pageNum, {
			pagePosition: hit.pagePosition
		});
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
				{#if !folder && savedFolder}
					<button
						type="button"
						disabled={isReopeningFolder}
						onclick={() => void reopenSavedFolder(true)}
					>
						{isReopeningFolder ? 'Reopening…' : `Reopen "${savedFolder.name || 'last folder'}"`}
					</button>
					<button
						type="button"
						disabled={isReopeningFolder}
						onclick={() => void forgetSavedFolder()}
					>
						Forget
					</button>
				{/if}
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
					{#if isPendingSemantic}
						<span> (waiting for ONNX…)</span>
					{:else if isEmbeddingQuery}
						<span> (running ONNX…)</span>
					{/if}
				</output>

				<fieldset>
					<legend>Search mode</legend>
					<button
						type="button"
						aria-pressed={selectedMode === 'auto'}
						title="Automatically choose Regex, Lexical, or Hybrid (Lexical + ONNX)"
						onclick={() => setMode('auto')}
					>
						Auto
					</button>
					<button
						type="button"
						aria-pressed={selectedMode === 'hybrid'}
						disabled={!loadedIndex.modelSupported}
						title={loadedIndex.modelSupported
							? 'Combine instant lexical search with local ONNX semantic embeddings'
							: 'Disabled because the index model is unsupported'}
						onclick={() => setMode('hybrid')}
					>
						Hybrid (Lexical + ONNX)
					</button>
					<button
						type="button"
						aria-pressed={selectedMode === 'lexical'}
						title="Instant accent-folded BM25 word and quoted phrase search"
						onclick={() => setMode('lexical')}
					>
						Lexical (Words)
					</button>
					<button
						type="button"
						aria-pressed={selectedMode === 'regex'}
						title="Match JavaScript regular expressions against raw page text"
						onclick={() => setMode('regex')}
					>
						Regex (/pattern/)
					</button>
					<p><small>{modeDescription}</small></p>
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
					{#if hitBreakdown}
						({hitBreakdown})
					{/if}
					{#if isPendingSemantic}
						— waiting for ONNX…
					{:else if isEmbeddingQuery}
						— running ONNX…
					{/if}
				</output>

				{#if hits.length === 0 && !searchError}
					<p>No matches found.</p>
				{:else}
					<ol>
						{#each displayHits as { hit, matchKind, matchLabel } (`${hit.fileIdx}:${hit.pageNum}`)}
							<li>
								<article data-match-kind={matchKind}>
									<header>
										<span data-match-badge={matchKind}>{matchLabel}</span>
										<strong>{hit.fileName}</strong>
										<span>[{hit.subject}]</span>
										<span>
											p.{hit.pageNum}{#if hit.pageArea}
												· {formatPageArea(hit.pageArea)}{/if}
										</span>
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

<style>
	button[aria-pressed='true'] {
		font-weight: 700;
		background-color: Highlight;
		color: HighlightText;
		border-color: Highlight;
	}

	article[data-match-kind] {
		border-left: 4px solid transparent;
		padding-left: 0.75rem;
		margin-bottom: 0.75rem;
	}

	article[data-match-kind='lexical'] {
		border-left-color: #137333;
	}

	article[data-match-kind='semantic'] {
		border-left-color: #7627bb;
	}

	article[data-match-kind='hybrid'] {
		border-left-color: #1967d2;
	}

	article[data-match-kind='regex'] {
		border-left-color: #b06000;
	}

	span[data-match-badge] {
		display: inline-block;
		font-size: 0.75em;
		font-weight: 700;
		letter-spacing: 0.03em;
		padding: 0.1em 0.45em;
		border-radius: 3px;
		border: 1px solid currentColor;
		margin-right: 0.4rem;
		vertical-align: middle;
	}

	span[data-match-badge='lexical'] {
		color: #137333;
		background-color: #e6f4ea;
	}

	span[data-match-badge='semantic'] {
		color: #7627bb;
		background-color: #f3e8fd;
	}

	span[data-match-badge='hybrid'] {
		color: #1967d2;
		background-color: #e8f0fe;
	}

	span[data-match-badge='regex'] {
		color: #b06000;
		background-color: #fef7e0;
	}
</style>
