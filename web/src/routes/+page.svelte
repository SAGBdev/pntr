<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import {
		Bm25Index,
		clearLastFolderHandle,
		createBlobUrlManager,
		detectDrift,
		detectSearchMode,
		EmbedClient,
		extractSubjects,
		getSubject,
		loadFromDirectoryHandle,
		loadFromFileList,
		loadLastFolderHandle,
		mergeHybridRrf,
		parsePointer,
		saveLastFolderHandle,
		searchRegex,
		searchVectors,
		verifyReadPermission,
		type DriftReport,
		type EmbedDevice,
		type EmbedProgressEvent,
		type LoadedFolder,
		type ParsedPointer,
		type ParsedPointerOk,
		type ResolvedSearchMode,
		type SavedFolderEntry,
		type SearchHit,
		type SearchMode
	} from '#lib';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import HeaderBar from '#lib/components/HeaderBar.svelte';
	import HealthPanel from '#lib/components/HealthPanel.svelte';
	import ResultsPanel from '#lib/components/ResultsPanel.svelte';
	import SearchBar from '#lib/components/SearchBar.svelte';
	import SubjectFilter from '#lib/components/SubjectFilter.svelte';

	type AppState = 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index' | 'loaded';
	type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';
	type MatchKind = 'regex' | 'lexical' | 'semantic' | 'hybrid';

	interface WindowWithPicker extends Window {
		showDirectoryPicker?: (options?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
	}

	const THEME_STORAGE_KEY = 'pntr-theme';
	const INDEX_COMMAND_PREFIX =
		'uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index';
	const LOCAL_INDEX_COMMAND_PREFIX = 'uvx --from ./indexer pntr index';
	const SEARCH_PLACEHOLDER = 'Search text, "exact phrase", or /regex/';
	const DEFAULT_SEARCH_LIMIT = 50;
	const SEMANTIC_CANDIDATE_LIMIT = 25;
	const SEMANTIC_MIN_SCORE = 0.79;
	const SEMANTIC_MAX_DROP = 0.08;
	const HYBRID_LEXICAL_WEIGHT = 1.4;
	const SEMANTIC_DEBOUNCE_MS = 300;
	const OFFLINE_SEMANTIC_MESSAGE =
		'Offline — lexical & regex ready; connect once to cache semantic model';

	let theme = $state<'dark' | 'light'>('dark');

	let folder = $state<LoadedFolder | null>(null);
	let savedFolder = $state<SavedFolderEntry | null>(null);
	let activeDirectoryHandle = $state<FileSystemDirectoryHandle | null>(null);
	let isReopeningFolder = $state(false);
	let isReloadingFolder = $state(false);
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
	let activeHitIndex = $state(-1);

	let semanticState = $state<SemanticState>('idle');
	let semanticDevice = $state<EmbedDevice | null>(null);
	let semanticProgress = $state<number | null>(null);
	let semanticStatusText = $state('');
	let semanticError = $state<string | null>(null);

	let copiedKey = $state<string | null>(null);
	let commandCopied = $state(false);
	let useLocalClone = $state(false);
	let uiNotice = $state<string | null>(null);
	let waitingWorker = $state<ServiceWorker | null>(null);
	const updateAvailable = $derived(waitingWorker !== null);

	let searchInputEl = $state<HTMLInputElement | null>(null);
	let fileInputEl = $state<HTMLInputElement | null>(null);
	let resultsListEl = $state<HTMLOListElement | null>(null);

	let bm25Index: Bm25Index | null = null;
	let embedClient: EmbedClient | null = null;
	let blobUrls = createBlobUrlManager();
	let driftAbortController: AbortController | null = null;
	let searchSeq = 0;
	let semanticDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	let copyTimer: ReturnType<typeof setTimeout> | null = null;
	let cmdCopyTimer: ReturnType<typeof setTimeout> | null = null;
	let uiNoticeTimer: ReturnType<typeof setTimeout> | null = null;
	let reloadOnControllerChange = false;

	const supportsDirectoryPicker = $derived(
		typeof window !== 'undefined' &&
			typeof (window as WindowWithPicker).showDirectoryPicker === 'function'
	);

	const canReloadFolder = $derived(supportsDirectoryPicker && activeDirectoryHandle !== null);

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

	const scopedPageCount = $derived.by(() => {
		if (!loadedIndex) return 0;
		if (!selectedSubject) return loadedIndex.header.stats.page_count;
		let count = 0;
		for (const [fileIdx] of loadedIndex.payload.pages) {
			const file = loadedIndex.payload.files[fileIdx];
			if (file && getSubject(file.path) === selectedSubject) count++;
		}
		return count;
	});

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
			return 'Lexical runs instant accent-folded BM25 word and "exact phrase" search.';
		}
		return 'Regex matches JavaScript regular expressions directly against raw page text.';
	});

	const activeCommandPrefix = $derived(
		useLocalClone ? LOCAL_INDEX_COMMAND_PREFIX : INDEX_COMMAND_PREFIX
	);
	const indexCommand = $derived(
		folder?.name ? `${activeCommandPrefix} "${folder.name}"` : `${activeCommandPrefix} <folder>`
	);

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

	function applyTheme(next: 'dark' | 'light'): void {
		theme = next;
		if (typeof document !== 'undefined') {
			document.documentElement.dataset.theme = next;
		}
		try {
			localStorage.setItem(THEME_STORAGE_KEY, next);
		} catch {
			// Storage may be restricted in private browsing contexts.
		}
	}

	function toggleTheme(): void {
		applyTheme(theme === 'dark' ? 'light' : 'dark');
	}

	function clearSemanticDebounce(): void {
		if (semanticDebounceTimer) {
			clearTimeout(semanticDebounceTimer);
			semanticDebounceTimer = null;
		}
		isPendingSemantic = false;
	}

	function dismissUiNotice(): void {
		if (uiNoticeTimer) {
			clearTimeout(uiNoticeTimer);
			uiNoticeTimer = null;
		}
		uiNotice = null;
	}

	function showUiNotice(message: string): void {
		uiNotice = message;
		if (uiNoticeTimer) clearTimeout(uiNoticeTimer);
		uiNoticeTimer = setTimeout(() => {
			uiNoticeTimer = null;
			uiNotice = null;
		}, 5000);
	}

	function cleanupResources(): void {
		clearSemanticDebounce();
		dismissUiNotice();
		if (driftAbortController) {
			driftAbortController.abort();
			driftAbortController = null;
		}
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
		activeHitIndex = -1;
	}

	function handleControllerChange(): void {
		if (!reloadOnControllerChange) return;
		reloadOnControllerChange = false;
		window.location.reload();
	}

	function applyServiceWorkerUpdate(): void {
		if (!waitingWorker) return;
		reloadOnControllerChange = true;
		waitingWorker.postMessage({ type: 'SKIP_WAITING' });
	}

	onMount(() => {
		try {
			const stored = localStorage.getItem(THEME_STORAGE_KEY);
			if (stored === 'light' || stored === 'dark') {
				applyTheme(stored);
			}
		} catch {
			// Ignore storage errors.
		}

		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
			void navigator.serviceWorker
				.getRegistration()
				.then((reg) => {
					if (!reg) return;
					if (reg.waiting && navigator.serviceWorker.controller) {
						waitingWorker = reg.waiting;
					}
					reg.addEventListener('updatefound', () => {
						const installing = reg.installing;
						if (!installing) return;
						installing.addEventListener('statechange', () => {
							if (installing.state === 'installed' && navigator.serviceWorker.controller) {
								waitingWorker = reg.waiting ?? installing;
							}
						});
					});
				})
				.catch(() => {
					// Ignore SW registration inspection errors.
				});
		}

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
		if (uiNoticeTimer) clearTimeout(uiNoticeTimer);
		if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
			navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
		}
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
				const isOffline =
					client.isOfflineError || (typeof navigator !== 'undefined' && navigator.onLine === false);
				if (isOffline) {
					semanticError = OFFLINE_SEMANTIC_MESSAGE;
					semanticStatusText = OFFLINE_SEMANTIC_MESSAGE;
				} else {
					semanticError = err instanceof Error ? err.message : String(err);
					semanticStatusText = `Semantic unavailable: ${semanticError}`;
				}
			});
	}

	function retrySemanticWorker(): void {
		const index = loadedIndex;
		if (!index || !index.modelSupported || !index.modelSpec) return;
		if (embedClient) {
			embedClient.dispose();
			embedClient = null;
		}
		startSemanticWorker(index);
	}

	async function applyLoadedFolder(
		nextFolder: LoadedFolder,
		options?: { preserveSearch?: boolean }
	): Promise<void> {
		const preserveSearch = options?.preserveSearch ?? false;
		const prevSubject = preserveSearch ? selectedSubject : null;

		cleanupResources();
		folder = nextFolder;
		folderError = null;
		parsedPointer = null;
		drift = null;
		if (!preserveSearch) {
			selectedSubject = null;
		}
		hits = [];
		totalMatches = 0;
		searchError = null;
		searchMs = null;

		if (!nextFolder.pointerFile) {
			selectedSubject = null;
			return;
		}

		let buffer: ArrayBuffer;
		try {
			buffer = await nextFolder.pointerFile.arrayBuffer();
		} catch (err) {
			selectedSubject = null;
			parsedPointer = {
				status: 'invalid',
				reason: `Failed to read .pntr file: ${err instanceof Error ? err.message : String(err)}`
			};
			return;
		}
		const parsed = await parsePointer(buffer);
		parsedPointer = parsed;

		if (parsed.status !== 'ok') {
			selectedSubject = null;
			return;
		}

		if (preserveSearch) {
			const nextSubjects = extractSubjects(parsed.payload.files);
			selectedSubject =
				prevSubject !== null && nextSubjects.includes(prevSubject) ? prevSubject : null;
		}

		bm25Index = new Bm25Index(parsed.payload);

		if (!parsed.modelSupported && selectedMode === 'hybrid') {
			selectedMode = 'auto';
		}

		startSemanticWorker(parsed);
		void runSearch();

		const controller = new AbortController();
		driftAbortController = controller;
		try {
			const result = await detectDrift(nextFolder, parsed.payload, {
				signal: controller.signal
			});
			if (controller.signal.aborted || driftAbortController !== controller) return;
			drift = result;
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (controller.signal.aborted || driftAbortController !== controller) return;
			folderError = `Failed to check folder drift: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			if (driftAbortController === controller) {
				driftAbortController = null;
			}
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
			activeDirectoryHandle = handle;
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
			activeDirectoryHandle = target.handle;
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

	async function reloadActiveFolder(): Promise<void> {
		const handle = activeDirectoryHandle;
		if (!handle || isReloadingFolder) return;
		isReloadingFolder = true;
		folderError = null;
		try {
			const perm = await verifyReadPermission(handle, true);
			if (perm !== 'granted') {
				folderError = `Permission to read "${handle.name || 'folder'}" was not granted.`;
				return;
			}
			const loaded = await loadFromDirectoryHandle(handle);
			await applyLoadedFolder(loaded, { preserveSearch: true });
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			folderError = err instanceof Error ? err.message : String(err);
		} finally {
			isReloadingFolder = false;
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
			activeDirectoryHandle = null;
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
			activeHitIndex = -1;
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
			if (activeHitIndex >= hits.length) activeHitIndex = hits.length - 1;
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
		if (activeHitIndex >= hits.length) activeHitIndex = hits.length - 1;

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
				if (activeHitIndex >= hits.length) activeHitIndex = hits.length - 1;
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

	function handleQueryInput(nextValue: string): void {
		query = nextValue;
		activeHitIndex = -1;
		void runSearch({ debounceSemantic: true });
	}

	function clearQuery(): void {
		query = '';
		activeHitIndex = -1;
		void runSearch();
		searchInputEl?.focus();
	}

	function setMode(mode: SearchMode): void {
		selectedMode = mode;
		activeHitIndex = -1;
		void runSearch();
	}

	function setSubject(subject: string | null): void {
		selectedSubject = subject;
		activeHitIndex = -1;
		void runSearch();
	}

	function openPdfHit(hit: SearchHit): void {
		if (!Object.hasOwn(pdfMap, hit.path)) return;
		const file = pdfMap[hit.path];
		const url = blobUrls.getUrl(file, hit.path, hit.pageNum, {
			pagePosition: hit.pagePosition
		});
		const opened = window.open(url, '_blank', 'noopener,noreferrer');
		if (opened === null) {
			showUiNotice(
				`Browser blocked opening "${hit.fileName}". Allow pop-ups for this site and try again.`
			);
		}
	}

	async function copyTextToClipboard(text: string): Promise<boolean> {
		if (navigator.clipboard?.writeText) {
			try {
				await navigator.clipboard.writeText(text);
				return true;
			} catch {
				// Fall through to execCommand fallback.
			}
		}

		try {
			const textarea = document.createElement('textarea');
			textarea.value = text;
			textarea.setAttribute('readonly', '');
			textarea.style.position = 'fixed';
			textarea.style.opacity = '0';
			document.body.appendChild(textarea);
			try {
				textarea.select();
				return document.execCommand('copy');
			} finally {
				document.body.removeChild(textarea);
			}
		} catch {
			return false;
		}
	}

	async function copyReference(hit: SearchHit): Promise<void> {
		const ref = `${hit.fileName} p.${hit.pageNum}`;
		const copied = await copyTextToClipboard(ref);
		if (!copied) {
			showUiNotice(`Could not copy "${ref}" — clipboard access was denied by the browser.`);
			return;
		}
		copiedKey = `${hit.fileIdx}:${hit.pageNum}`;
		if (copyTimer) clearTimeout(copyTimer);
		copyTimer = setTimeout(() => {
			copiedKey = null;
		}, 1500);
	}

	async function copyCommand(): Promise<void> {
		const copied = await copyTextToClipboard(indexCommand);
		if (!copied) {
			showUiNotice('Could not copy command — clipboard access was denied by the browser.');
			return;
		}
		commandCopied = true;
		if (cmdCopyTimer) clearTimeout(cmdCopyTimer);
		cmdCopyTimer = setTimeout(() => {
			commandCopied = false;
		}, 1500);
	}

	async function scrollActiveHitIntoView(): Promise<void> {
		await tick();
		if (activeHitIndex < 0 || !resultsListEl) return;
		const item = resultsListEl.children.item(activeHitIndex);
		if (item instanceof HTMLElement) {
			item.scrollIntoView({ block: 'nearest' });
		}
	}

	function handleSearchSubmit(): void {
		if (activeHitIndex >= 0 && activeHitIndex < hits.length) {
			openPdfHit(hits[activeHitIndex]);
			return;
		}
		void runSearch();
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (appState !== 'loaded') return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		const target = event.target as HTMLElement | null;
		const tag = target?.tagName.toLowerCase();
		const isSearchInput = target === searchInputEl;
		const isFormControl =
			tag === 'input' ||
			tag === 'textarea' ||
			tag === 'select' ||
			Boolean(target?.isContentEditable);

		if (event.key === '/' && !isFormControl) {
			if (searchInputEl) {
				event.preventDefault();
				searchInputEl.focus();
				searchInputEl.select();
			}
			return;
		}

		if (event.key === 'Escape' && isSearchInput) {
			event.preventDefault();
			if (query.length > 0) {
				query = '';
				activeHitIndex = -1;
				void runSearch();
			} else {
				activeHitIndex = -1;
				searchInputEl?.blur();
			}
			return;
		}

		if (
			(event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
			(!isFormControl || isSearchInput)
		) {
			if (hits.length === 0) return;
			event.preventDefault();
			if (event.key === 'ArrowDown') {
				activeHitIndex = activeHitIndex < hits.length - 1 ? activeHitIndex + 1 : hits.length - 1;
			} else {
				activeHitIndex = activeHitIndex > 0 ? activeHitIndex - 1 : -1;
			}
			void scrollActiveHitIntoView();
			return;
		}

		if (
			event.key === 'Enter' &&
			!isFormControl &&
			activeHitIndex >= 0 &&
			activeHitIndex < hits.length
		) {
			event.preventDefault();
			openPdfHit(hits[activeHitIndex]);
			return;
		}

		if (
			(event.key === 'c' || event.key === 'C') &&
			!isFormControl &&
			activeHitIndex >= 0 &&
			activeHitIndex < hits.length
		) {
			event.preventDefault();
			void copyReference(hits[activeHitIndex]);
		}
	}
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class="app-shell">
	<HeaderBar
		{appState}
		{semanticState}
		{folder}
		{parsedPointer}
		{savedFolder}
		{supportsDirectoryPicker}
		{canReloadFolder}
		{isReopeningFolder}
		{isReloadingFolder}
		{folderError}
		{uiNotice}
		{theme}
		{updateAvailable}
		{indexCommand}
		{commandCopied}
		bind:fileInputEl
		onOpenPicker={() => void handleDirectoryPicker()}
		onReopenSaved={() => void reopenSavedFolder(true)}
		onReloadFolder={() => void reloadActiveFolder()}
		onForgetSaved={() => void forgetSavedFolder()}
		onFileInputChange={(e: Event) => void handleFileInputChange(e)}
		onToggleTheme={toggleTheme}
		onApplyUpdate={applyServiceWorkerUpdate}
		onDismissNotice={dismissUiNotice}
		onCopyCommand={() => void copyCommand()}
	/>

	<main
		class="app-main"
		data-state={appState}
		data-has-subjects={subjects.length > 0 ? 'true' : 'false'}
		data-model-mismatch={modelMismatch ? 'true' : undefined}
	>
		{#if appState === 'empty'}
			<EmptyState
				state="empty"
				{folder}
				{savedFolder}
				{supportsDirectoryPicker}
				{isReopeningFolder}
				{indexCommand}
				{commandCopied}
				{useLocalClone}
				onOpenPicker={() => void handleDirectoryPicker()}
				onReopenSaved={() => void reopenSavedFolder(true)}
				onCopyCommand={() => void copyCommand()}
				onToggleLocalClone={() => (useLocalClone = !useLocalClone)}
			/>
		{:else if appState === 'missing-index'}
			<EmptyState
				state="missing-index"
				{folder}
				{savedFolder}
				{supportsDirectoryPicker}
				{isReopeningFolder}
				{indexCommand}
				{commandCopied}
				{useLocalClone}
				onOpenPicker={() => void handleDirectoryPicker()}
				onReopenSaved={() => void reopenSavedFolder(true)}
				onCopyCommand={() => void copyCommand()}
				onToggleLocalClone={() => (useLocalClone = !useLocalClone)}
			/>
		{:else if appState === 'schema-mismatch' && parsedPointer?.status === 'schema_mismatch'}
			<EmptyState
				state="schema-mismatch"
				{folder}
				{savedFolder}
				{supportsDirectoryPicker}
				{isReopeningFolder}
				reason={parsedPointer.reason}
				{indexCommand}
				{commandCopied}
				{useLocalClone}
				onOpenPicker={() => void handleDirectoryPicker()}
				onReopenSaved={() => void reopenSavedFolder(true)}
				onCopyCommand={() => void copyCommand()}
				onToggleLocalClone={() => (useLocalClone = !useLocalClone)}
			/>
		{:else if appState === 'invalid-index' && parsedPointer?.status === 'invalid'}
			<EmptyState
				state="invalid-index"
				{folder}
				{savedFolder}
				{supportsDirectoryPicker}
				{isReopeningFolder}
				reason={parsedPointer.reason}
				{indexCommand}
				{commandCopied}
				{useLocalClone}
				onOpenPicker={() => void handleDirectoryPicker()}
				onReopenSaved={() => void reopenSavedFolder(true)}
				onCopyCommand={() => void copyCommand()}
				onToggleLocalClone={() => (useLocalClone = !useLocalClone)}
			/>
		{:else if appState === 'loaded' && loadedIndex && folder}
			{#if subjects.length > 0}
				<SubjectFilter {subjects} {selectedSubject} onSelectSubject={setSubject} />
			{/if}

			<SearchBar
				{query}
				placeholder={SEARCH_PLACEHOLDER}
				{selectedMode}
				{activeMode}
				{modeBadgeText}
				{modeDescription}
				modelSupported={loadedIndex.modelSupported}
				{isPendingSemantic}
				{isEmbeddingQuery}
				bind:inputEl={searchInputEl}
				onInput={handleQueryInput}
				onSubmit={handleSearchSubmit}
				onSelectMode={setMode}
				onClear={clearQuery}
			/>

			<ResultsPanel
				{query}
				{selectedSubject}
				{scopedPageCount}
				totalPageCount={loadedIndex.header.stats.page_count}
				{totalMatches}
				{displayHits}
				{activeHitIndex}
				{searchMs}
				{activeMode}
				{hitBreakdown}
				{searchError}
				{isPendingSemantic}
				{isEmbeddingQuery}
				{semanticAvailable}
				{semanticState}
				{pdfMap}
				{copiedKey}
				bind:resultsListEl
				onOpenHit={openPdfHit}
				onCopyHit={(hit: SearchHit) => void copyReference(hit)}
			/>
		{/if}
	</main>

	{#if appState === 'loaded' && loadedIndex && folder}
		<HealthPanel
			index={loadedIndex}
			{drift}
			{driftCount}
			{scannedFiles}
			{errorFiles}
			{modelMismatch}
			{semanticState}
			{semanticDevice}
			{semanticProgress}
			{semanticStatusText}
			{semanticError}
			{indexCommand}
			{commandCopied}
			{useLocalClone}
			{canReloadFolder}
			{isReloadingFolder}
			onCopyCommand={() => void copyCommand()}
			onToggleLocalClone={() => (useLocalClone = !useLocalClone)}
			onReloadFolder={() => void reloadActiveFolder()}
			onRetrySemantic={retrySemanticWorker}
		/>
	{/if}
</div>
