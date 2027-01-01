import { tick } from 'svelte';
import {
	Bm25Index,
	clearLastFolderHandle,
	createBlobUrlManager,
	detectDrift,
	detectSearchMode,
	EmbedClient,
	extractSubjectCounts,
	extractSubjects,
	getSubject,
	loadFromDirectoryEntry,
	loadFromDirectoryHandle,
	loadFromFileList,
	loadLastFolderHandle,
	mergeHybridRrf,
	parsePointer,
	saveLastFolderHandle,
	searchRegex,
	searchVectors,
	shouldShowSubjectRail,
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
} from './index';

export type AppState = 'empty' | 'missing-index' | 'schema-mismatch' | 'invalid-index' | 'loaded';
export type FolderLoadPhase = 'scanning' | 'parsing' | 'indexing';
export type SemanticState = 'idle' | 'unsupported' | 'warming-up' | 'ready' | 'error';
export type MatchKind = 'regex' | 'lexical' | 'semantic' | 'hybrid';

export interface DisplayHit {
	hit: SearchHit;
	matchKind: MatchKind;
	matchLabel: string;
}

interface WindowWithPicker extends Window {
	showDirectoryPicker?: (options?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
}

interface DataTransferItemWithHandle extends DataTransferItem {
	getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
}

function yieldToPaint(): Promise<void> {
	return new Promise((resolve) => {
		if (typeof requestAnimationFrame === 'function') {
			requestAnimationFrame(() => setTimeout(resolve, 0));
		} else {
			setTimeout(resolve, 0);
		}
	});
}

const THEME_STORAGE_KEY = 'pntr-theme';
const INDEX_COMMAND_PREFIX =
	'uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index';
const LOCAL_INDEX_COMMAND_PREFIX = 'uvx --from ./indexer pntr index';
export const SEARCH_PLACEHOLDER = 'Search text, "exact phrase", or /regex/';
const DEFAULT_SEARCH_LIMIT = 50;
const SEMANTIC_CANDIDATE_LIMIT = 25;
const SEMANTIC_MIN_SCORE = 0.79;
const SEMANTIC_MAX_DROP = 0.08;
const HYBRID_LEXICAL_WEIGHT = 1.4;
const SEMANTIC_DEBOUNCE_MS = 300;
const OFFLINE_SEMANTIC_MESSAGE =
	'Offline — lexical & regex ready; connect once to cache semantic model';

export function getMatchKind(hit: SearchHit): MatchKind {
	if (hit.sources.includes('regex')) return 'regex';
	const hasLexical = hit.sources.includes('lexical');
	const hasSemantic = hit.sources.includes('semantic');
	if (hasLexical && hasSemantic) return 'hybrid';
	if (hasSemantic) return 'semantic';
	return 'lexical';
}

export function getMatchLabel(hit: SearchHit): string {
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

export class PntrSession {
	theme = $state<'dark' | 'light'>(
		typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
			? 'light'
			: 'dark'
	);

	folder = $state<LoadedFolder | null>(null);
	savedFolder = $state<SavedFolderEntry | null>(null);
	activeDirectoryHandle = $state<FileSystemDirectoryHandle | null>(null);
	isReopeningFolder = $state(false);
	isReloadingFolder = $state(false);
	folderLoadPhase = $state<FolderLoadPhase | null>(null);
	folderError = $state<string | null>(null);
	parsedPointer = $state<ParsedPointer | null>(null);
	drift = $state<DriftReport | null>(null);

	query = $state('');
	selectedMode = $state<SearchMode>('auto');
	selectedSubject = $state<string | null>(null);

	hits = $state<SearchHit[]>([]);
	totalMatches = $state(0);
	searchError = $state<string | null>(null);
	searchMs = $state<number | null>(null);
	activeMode = $state<ResolvedSearchMode>('lexical');
	isPendingSemantic = $state(false);
	isEmbeddingQuery = $state(false);
	activeHitIndex = $state(-1);

	semanticState = $state<SemanticState>('idle');
	semanticDevice = $state<EmbedDevice | null>(null);
	semanticProgress = $state<number | null>(null);
	semanticStatusText = $state('');
	semanticError = $state<string | null>(null);

	copiedKey = $state<string | null>(null);
	commandCopied = $state(false);
	useLocalClone = $state(false);
	uiNotice = $state<string | null>(null);
	waitingWorker = $state<ServiceWorker | null>(null);

	searchInputEl = $state<HTMLInputElement | null>(null);
	fileInputEl = $state<HTMLInputElement | null>(null);
	resultsListEl = $state<HTMLOListElement | null>(null);

	#bm25Index: Bm25Index | null = null;
	#embedClient: EmbedClient | null = null;
	#blobUrls = createBlobUrlManager();
	#driftAbortController: AbortController | null = null;
	#searchSeq = 0;
	#semanticDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	#copyTimer: ReturnType<typeof setTimeout> | null = null;
	#cmdCopyTimer: ReturnType<typeof setTimeout> | null = null;
	#uiNoticeTimer: ReturnType<typeof setTimeout> | null = null;
	#reloadOnControllerChange = false;

	updateAvailable = $derived(this.waitingWorker !== null);

	supportsDirectoryPicker = $derived(
		typeof window !== 'undefined' &&
			typeof (window as WindowWithPicker).showDirectoryPicker === 'function'
	);

	canReloadFolder = $derived(this.supportsDirectoryPicker && this.activeDirectoryHandle !== null);

	isLoadingFolder = $derived(this.folderLoadPhase !== null);

	folderLoadLabel = $derived.by(() => {
		if (this.folderLoadPhase === 'scanning') return 'Scanning folder…';
		if (this.folderLoadPhase === 'parsing') return 'Reading .pntr…';
		if (this.folderLoadPhase === 'indexing') return 'Building search index…';
		return '';
	});

	loadedIndex = $derived<ParsedPointerOk | null>(
		this.parsedPointer?.status === 'ok' ? this.parsedPointer : null
	);

	pdfMap = $derived.by(() => {
		const map: Record<string, File> = {};
		if (this.folder) {
			for (const pdf of this.folder.pdfs) {
				map[pdf.path] = pdf.file;
			}
		}
		return map;
	});

	appState = $derived.by<AppState>(() => {
		if (!this.folder) return 'empty';
		if (!this.folder.pointerFile || !this.parsedPointer) return 'missing-index';
		if (this.parsedPointer.status === 'schema_mismatch') return 'schema-mismatch';
		if (this.parsedPointer.status === 'invalid') return 'invalid-index';
		return 'loaded';
	});

	subjectCounts = $derived(
		this.loadedIndex ? extractSubjectCounts(this.loadedIndex.payload.files) : []
	);

	subjects = $derived(this.subjectCounts.map((entry) => entry.name));

	totalFileCount = $derived(this.loadedIndex ? this.loadedIndex.payload.files.length : 0);

	showSubjectRail = $derived(shouldShowSubjectRail(this.subjects));

	scopedPageCount = $derived.by(() => {
		if (!this.loadedIndex) return 0;
		if (!this.selectedSubject) return this.loadedIndex.header.stats.page_count;
		let count = 0;
		for (const [fileIdx] of this.loadedIndex.payload.pages) {
			const file = this.loadedIndex.payload.files[fileIdx];
			if (file && getSubject(file.path) === this.selectedSubject) count++;
		}
		return count;
	});

	scannedFiles = $derived(
		this.loadedIndex
			? this.loadedIndex.payload.files.filter(
					(file) => file.status === 'scanned' || file.status === 'partial_scanned'
				)
			: []
	);

	errorFiles = $derived(
		this.loadedIndex ? this.loadedIndex.payload.files.filter((file) => file.status === 'error') : []
	);

	driftCount = $derived(
		this.drift
			? this.drift.added.length + this.drift.modified.length + this.drift.deleted.length
			: 0
	);

	modelMismatch = $derived(this.loadedIndex !== null && !this.loadedIndex.modelSupported);

	semanticAvailable = $derived(
		this.loadedIndex !== null &&
			this.loadedIndex.modelSupported &&
			(this.semanticState === 'ready' || this.semanticState === 'warming-up')
	);

	detectedMode = $derived(
		detectSearchMode(this.query, this.loadedIndex !== null && this.loadedIndex.modelSupported)
	);

	modeBadgeText = $derived.by(() => {
		if (this.selectedMode === 'auto') {
			return `AUTO → ${this.detectedMode.toUpperCase()}`;
		}
		return this.selectedMode.toUpperCase();
	});

	modeDescription = $derived.by(() => {
		if (this.selectedMode === 'auto') {
			return 'Auto picks Regex, Lexical, or Hybrid (Lexical + ONNX) from your query.';
		}
		if (this.selectedMode === 'hybrid') {
			return 'Hybrid combines instant lexical word matching with the local ONNX semantic model.';
		}
		if (this.selectedMode === 'lexical') {
			return 'Lexical runs instant accent-folded BM25 word and "exact phrase" search.';
		}
		return 'Regex matches JavaScript regular expressions directly against raw page text.';
	});

	activeCommandPrefix = $derived(
		this.useLocalClone ? LOCAL_INDEX_COMMAND_PREFIX : INDEX_COMMAND_PREFIX
	);

	indexCommand = $derived(
		this.folder?.name
			? `${this.activeCommandPrefix} "${this.folder.name}"`
			: `${this.activeCommandPrefix} <folder>`
	);

	displayHits = $derived<DisplayHit[]>(
		this.hits.map((hit) => ({
			hit,
			matchKind: getMatchKind(hit),
			matchLabel: getMatchLabel(hit)
		}))
	);

	hitBreakdown = $derived.by(() => {
		let hybrid = 0;
		let lexical = 0;
		let semantic = 0;
		let regex = 0;
		for (const hit of this.hits) {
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

	#handleControllerChange = (): void => {
		if (!this.#reloadOnControllerChange) return;
		this.#reloadOnControllerChange = false;
		window.location.reload();
	};

	applyTheme(next: 'dark' | 'light'): void {
		this.theme = next;
		if (typeof document !== 'undefined') {
			document.documentElement.dataset.theme = next;
		}
		try {
			localStorage.setItem(THEME_STORAGE_KEY, next);
		} catch {
			// Storage may be restricted in private browsing contexts.
		}
	}

	toggleTheme(): void {
		this.applyTheme(this.theme === 'dark' ? 'light' : 'dark');
	}

	toggleLocalClone(): void {
		this.useLocalClone = !this.useLocalClone;
	}

	#clearSemanticDebounce(): void {
		if (this.#semanticDebounceTimer) {
			clearTimeout(this.#semanticDebounceTimer);
			this.#semanticDebounceTimer = null;
		}
		this.isPendingSemantic = false;
	}

	dismissUiNotice(): void {
		if (this.#uiNoticeTimer) {
			clearTimeout(this.#uiNoticeTimer);
			this.#uiNoticeTimer = null;
		}
		this.uiNotice = null;
	}

	#showUiNotice(message: string): void {
		this.uiNotice = message;
		if (this.#uiNoticeTimer) clearTimeout(this.#uiNoticeTimer);
		this.#uiNoticeTimer = setTimeout(() => {
			this.#uiNoticeTimer = null;
			this.uiNotice = null;
		}, 5000);
	}

	#cleanupResources(): void {
		this.#clearSemanticDebounce();
		this.dismissUiNotice();
		if (this.#driftAbortController) {
			this.#driftAbortController.abort();
			this.#driftAbortController = null;
		}
		this.#searchSeq += 1;
		this.#bm25Index = null;
		this.#blobUrls.revokeAll();
		this.#blobUrls = createBlobUrlManager();
		if (this.#embedClient) {
			this.#embedClient.dispose();
			this.#embedClient = null;
		}
		this.semanticState = 'idle';
		this.semanticDevice = null;
		this.semanticProgress = null;
		this.semanticStatusText = '';
		this.semanticError = null;
		this.isPendingSemantic = false;
		this.isEmbeddingQuery = false;
		this.activeHitIndex = -1;
	}

	applyServiceWorkerUpdate(): void {
		if (!this.waitingWorker) return;
		this.#reloadOnControllerChange = true;
		this.waitingWorker.postMessage({ type: 'SKIP_WAITING' });
	}

	mount(): void {
		this.theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';

		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.addEventListener('controllerchange', this.#handleControllerChange);
			void navigator.serviceWorker
				.getRegistration()
				.then((reg) => {
					if (!reg) return;
					if (reg.waiting && navigator.serviceWorker.controller) {
						this.waitingWorker = reg.waiting;
					}
					reg.addEventListener('updatefound', () => {
						const installing = reg.installing;
						if (!installing) return;
						installing.addEventListener('statechange', () => {
							if (installing.state === 'installed' && navigator.serviceWorker.controller) {
								this.waitingWorker = reg.waiting ?? installing;
							}
						});
					});
				})
				.catch(() => {
					// Ignore SW registration inspection errors.
				});
		}

		if (!this.supportsDirectoryPicker) return;
		void (async () => {
			const saved = await loadLastFolderHandle();
			if (!saved || this.folder) return;
			this.savedFolder = saved;
			const perm = await verifyReadPermission(saved.handle, false);
			if (perm === 'granted' && !this.folder) {
				await this.reopenSavedFolder(false);
			}
		})();
	}

	destroy(): void {
		this.#cleanupResources();
		if (this.#copyTimer) clearTimeout(this.#copyTimer);
		if (this.#cmdCopyTimer) clearTimeout(this.#cmdCopyTimer);
		if (this.#uiNoticeTimer) clearTimeout(this.#uiNoticeTimer);
		if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
			navigator.serviceWorker.removeEventListener('controllerchange', this.#handleControllerChange);
		}
	}

	#startSemanticWorker(index: ParsedPointerOk): void {
		if (!index.modelSupported || !index.modelSpec) {
			this.semanticState = 'unsupported';
			this.semanticStatusText = `Unsupported model "${index.header.model.id}". Semantic search disabled; regex and lexical remain active.`;
			return;
		}

		const client = new EmbedClient();
		this.#embedClient = client;
		this.semanticState = 'warming-up';
		this.semanticProgress = 0;
		this.semanticStatusText = `Loading ${index.modelSpec.id}...`;
		this.semanticError = null;

		client.onProgress((event: EmbedProgressEvent) => {
			if (this.#embedClient !== client) return;
			if (typeof event.progress === 'number') {
				this.semanticProgress = Math.round(event.progress);
			}
			const fileLabel = event.file ? ` (${event.file})` : '';
			this.semanticStatusText = `${event.status}${fileLabel}`;
		});

		void client
			.init(index.modelSpec)
			.then((device) => {
				if (this.#embedClient !== client) return;
				this.semanticState = 'ready';
				this.semanticDevice = device;
				this.semanticProgress = 100;
				this.semanticStatusText = `Ready (${device})`;
				void this.runSearch();
			})
			.catch((err: unknown) => {
				if (this.#embedClient !== client) return;
				if (err instanceof DOMException && err.name === 'AbortError') return;
				this.semanticState = 'error';
				const isOffline =
					client.isOfflineError || (typeof navigator !== 'undefined' && navigator.onLine === false);
				if (isOffline) {
					this.semanticError = OFFLINE_SEMANTIC_MESSAGE;
					this.semanticStatusText = OFFLINE_SEMANTIC_MESSAGE;
				} else {
					this.semanticError = err instanceof Error ? err.message : String(err);
					this.semanticStatusText = `Semantic unavailable: ${this.semanticError}`;
				}
			});
	}

	retrySemanticWorker(): void {
		const index = this.loadedIndex;
		if (!index || !index.modelSupported || !index.modelSpec) return;
		if (this.#embedClient) {
			this.#embedClient.dispose();
			this.#embedClient = null;
		}
		this.#startSemanticWorker(index);
	}

	async applyLoadedFolder(
		nextFolder: LoadedFolder,
		options?: { preserveSearch?: boolean }
	): Promise<void> {
		const preserveSearch = options?.preserveSearch ?? false;
		const prevSubject = preserveSearch ? this.selectedSubject : null;

		this.#cleanupResources();
		this.folder = nextFolder;
		this.folderError = null;
		this.parsedPointer = null;
		this.drift = null;
		if (!preserveSearch) {
			this.selectedSubject = null;
		}
		this.hits = [];
		this.totalMatches = 0;
		this.searchError = null;
		this.searchMs = null;

		if (!nextFolder.pointerFile) {
			this.selectedSubject = null;
			this.folderLoadPhase = null;
			return;
		}

		let parsed: ParsedPointer;
		try {
			this.folderLoadPhase = 'parsing';
			let buffer: ArrayBuffer;
			try {
				buffer = await nextFolder.pointerFile.arrayBuffer();
			} catch (err) {
				this.selectedSubject = null;
				this.parsedPointer = {
					status: 'invalid',
					reason: `Failed to read .pntr file: ${err instanceof Error ? err.message : String(err)}`
				};
				return;
			}
			parsed = await parsePointer(buffer);
			this.parsedPointer = parsed;

			if (parsed.status !== 'ok') {
				this.selectedSubject = null;
				return;
			}

			if (preserveSearch) {
				const nextSubjects = extractSubjects(parsed.payload.files);
				this.selectedSubject =
					shouldShowSubjectRail(nextSubjects) &&
					prevSubject !== null &&
					nextSubjects.includes(prevSubject)
						? prevSubject
						: null;
			}

			this.folderLoadPhase = 'indexing';
			await yieldToPaint();
			this.#bm25Index = new Bm25Index(parsed.payload);
		} finally {
			this.folderLoadPhase = null;
		}

		if (!parsed.modelSupported && this.selectedMode === 'hybrid') {
			this.selectedMode = 'auto';
		}

		this.#startSemanticWorker(parsed);
		void this.runSearch();

		const controller = new AbortController();
		this.#driftAbortController = controller;
		try {
			const result = await detectDrift(nextFolder, parsed.payload, {
				signal: controller.signal
			});
			if (controller.signal.aborted || this.#driftAbortController !== controller) return;
			this.drift = result;
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (controller.signal.aborted || this.#driftAbortController !== controller) return;
			this.folderError = `Failed to check folder drift: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			if (this.#driftAbortController === controller) {
				this.#driftAbortController = null;
			}
		}
	}

	async handleDirectoryPicker(): Promise<void> {
		const picker = (window as WindowWithPicker).showDirectoryPicker;
		if (!picker) {
			this.fileInputEl?.click();
			return;
		}
		if (this.isLoadingFolder) return;
		try {
			this.folderError = null;
			const handle = await picker({ mode: 'read' });
			this.folderLoadPhase = 'scanning';
			const loaded = await loadFromDirectoryHandle(handle);
			this.activeDirectoryHandle = handle;
			await this.applyLoadedFolder(loaded);
			const persisted = await saveLastFolderHandle(handle);
			if (persisted) {
				this.savedFolder = { handle, name: handle.name || loaded.name, savedAt: Date.now() };
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			this.folderError = err instanceof Error ? err.message : String(err);
		} finally {
			this.folderLoadPhase = null;
		}
	}

	async reopenSavedFolder(requestPermission: boolean): Promise<void> {
		const target = this.savedFolder;
		if (!target || this.isLoadingFolder) return;
		this.isReopeningFolder = true;
		this.folderError = null;
		try {
			const perm = await verifyReadPermission(target.handle, requestPermission);
			if (perm !== 'granted') {
				if (requestPermission) {
					this.folderError = `Permission to read "${target.name || 'saved folder'}" was not granted.`;
				}
				return;
			}
			this.folderLoadPhase = 'scanning';
			const loaded = await loadFromDirectoryHandle(target.handle);
			this.activeDirectoryHandle = target.handle;
			await this.applyLoadedFolder(loaded);
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			if (err instanceof DOMException && err.name === 'NotFoundError') {
				const missingName = target.name || 'saved folder';
				await clearLastFolderHandle();
				this.savedFolder = null;
				this.folderError = `Saved folder "${missingName}" could not be found. It may have been moved or deleted.`;
				return;
			}
			this.folderError = err instanceof Error ? err.message : String(err);
		} finally {
			this.folderLoadPhase = null;
			this.isReopeningFolder = false;
		}
	}

	async reloadActiveFolder(): Promise<void> {
		const handle = this.activeDirectoryHandle;
		if (!handle || this.isReloadingFolder || this.isLoadingFolder) return;
		this.isReloadingFolder = true;
		this.folderError = null;
		try {
			const perm = await verifyReadPermission(handle, true);
			if (perm !== 'granted') {
				this.folderError = `Permission to read "${handle.name || 'folder'}" was not granted.`;
				return;
			}
			this.folderLoadPhase = 'scanning';
			const loaded = await loadFromDirectoryHandle(handle);
			await this.applyLoadedFolder(loaded, { preserveSearch: true });
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			this.folderError = err instanceof Error ? err.message : String(err);
		} finally {
			this.folderLoadPhase = null;
			this.isReloadingFolder = false;
		}
	}

	async forgetSavedFolder(): Promise<void> {
		await clearLastFolderHandle();
		this.savedFolder = null;
	}

	async handleFileInputChange(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		if (!input.files || input.files.length === 0 || this.isLoadingFolder) {
			input.value = '';
			return;
		}
		try {
			this.folderError = null;
			this.folderLoadPhase = 'scanning';
			const loaded = loadFromFileList(input.files);
			this.activeDirectoryHandle = null;
			await this.applyLoadedFolder(loaded);
		} catch (err) {
			this.folderError = err instanceof Error ? err.message : String(err);
		} finally {
			this.folderLoadPhase = null;
			input.value = '';
		}
	}

	handleFolderDrop(dataTransfer: DataTransfer | null): void {
		if (!dataTransfer || this.isLoadingFolder) return;

		// Read DataTransfer synchronously before any await (cleared after the event turn).
		const items = Array.from(dataTransfer.items ?? []).filter((item) => item.kind === 'file');
		if (items.length === 0) {
			const files = dataTransfer.files;
			if (files.length > 1) {
				this.folderError = 'Drop a single folder containing PDFs and a .pntr index.';
			} else if (files.length === 1) {
				this.folderError =
					'Drop a single folder containing PDFs and a .pntr index, not individual files.';
			}
			return;
		}

		if (items.length > 1) {
			this.folderError = 'Drop a single folder containing PDFs and a .pntr index.';
			return;
		}

		const item = items[0] as DataTransferItemWithHandle;
		const handlePromise =
			typeof item.getAsFileSystemHandle === 'function' ? item.getAsFileSystemHandle() : null;
		const entry =
			!handlePromise && typeof item.webkitGetAsEntry === 'function'
				? item.webkitGetAsEntry()
				: null;

		if (!handlePromise && !entry) {
			this.folderError =
				'Folder drag-and-drop is not supported in this browser. Use Choose folder instead.';
			return;
		}

		this.folderError = null;
		void (async () => {
			try {
				if (handlePromise) {
					const handle = await handlePromise;
					if (!handle || handle.kind !== 'directory') {
						this.folderError =
							'Drop a single folder containing PDFs and a .pntr index, not individual files.';
						return;
					}
					const dirHandle = handle as FileSystemDirectoryHandle;
					this.folderLoadPhase = 'scanning';
					const loaded = await loadFromDirectoryHandle(dirHandle);
					this.activeDirectoryHandle = dirHandle;
					await this.applyLoadedFolder(loaded);
					const persisted = await saveLastFolderHandle(dirHandle);
					if (persisted) {
						this.savedFolder = {
							handle: dirHandle,
							name: dirHandle.name || loaded.name,
							savedAt: Date.now()
						};
					}
					return;
				}

				if (!entry || !entry.isDirectory) {
					this.folderError =
						'Drop a single folder containing PDFs and a .pntr index, not individual files.';
					return;
				}
				this.folderLoadPhase = 'scanning';
				const loaded = await loadFromDirectoryEntry(entry as FileSystemDirectoryEntry);
				this.activeDirectoryHandle = null;
				await this.applyLoadedFolder(loaded);
			} catch (err) {
				if (err instanceof DOMException && err.name === 'AbortError') return;
				this.folderError = err instanceof Error ? err.message : String(err);
			} finally {
				this.folderLoadPhase = null;
			}
		})();
	}

	async runSearch(options?: { debounceSemantic?: boolean }): Promise<void> {
		this.#clearSemanticDebounce();
		const seq = ++this.#searchSeq;
		const index = this.loadedIndex;
		const trimmed = this.query.trim();

		if (!index || trimmed === '') {
			this.hits = [];
			this.totalMatches = 0;
			this.searchError = null;
			this.searchMs = null;
			this.activeHitIndex = -1;
			this.isEmbeddingQuery = false;
			this.activeMode = this.selectedMode === 'auto' ? 'lexical' : this.selectedMode;
			return;
		}

		const t0 = performance.now();
		const targetMode: ResolvedSearchMode =
			this.selectedMode === 'auto'
				? detectSearchMode(trimmed, index.modelSupported)
				: this.selectedMode === 'hybrid' && !index.modelSupported
					? 'lexical'
					: this.selectedMode;

		this.activeMode = targetMode;

		if (targetMode === 'regex') {
			this.isEmbeddingQuery = false;
			const res = searchRegex(index.payload, trimmed, {
				subject: this.selectedSubject,
				limit: DEFAULT_SEARCH_LIMIT
			});
			if (seq !== this.#searchSeq) return;
			this.hits = res.hits;
			this.totalMatches = res.totalMatches;
			this.searchError = res.error;
			this.searchMs = performance.now() - t0;
			if (this.activeHitIndex >= this.hits.length) this.activeHitIndex = this.hits.length - 1;
			return;
		}

		const lexicalRes = this.#bm25Index
			? this.#bm25Index.search(trimmed, {
					subject: this.selectedSubject,
					limit: DEFAULT_SEARCH_LIMIT
				})
			: { mode: 'lexical' as const, hits: [], totalMatches: 0, error: null };

		if (seq !== this.#searchSeq) return;
		const lexicalMs = performance.now() - t0;
		this.hits = lexicalRes.hits;
		this.totalMatches = lexicalRes.totalMatches;
		this.searchError = lexicalRes.error;
		this.searchMs = lexicalMs;
		if (this.activeHitIndex >= this.hits.length) this.activeHitIndex = this.hits.length - 1;

		if (targetMode !== 'hybrid' || !this.#embedClient || this.semanticState !== 'ready') {
			this.isEmbeddingQuery = false;
			return;
		}

		const executeSemanticMerge = async (): Promise<void> => {
			if (seq !== this.#searchSeq || !this.#embedClient || this.semanticState !== 'ready') return;
			this.isPendingSemantic = false;
			this.isEmbeddingQuery = true;
			const semanticStart = performance.now();
			try {
				const { vector } = await this.#embedClient.embed(trimmed);
				if (seq !== this.#searchSeq) return;
				const semanticRes = searchVectors(index, vector, {
					subject: this.selectedSubject,
					limit: SEMANTIC_CANDIDATE_LIMIT,
					minScore: SEMANTIC_MIN_SCORE,
					maxScoreDrop: SEMANTIC_MAX_DROP
				});
				const merged = mergeHybridRrf(lexicalRes, semanticRes, {
					limit: DEFAULT_SEARCH_LIMIT,
					lexicalWeight: HYBRID_LEXICAL_WEIGHT,
					semanticWeight: 1
				});
				this.hits = merged.hits;
				this.totalMatches = merged.totalMatches;
				this.searchError = merged.error;
				this.searchMs = lexicalMs + (performance.now() - semanticStart);
				if (this.activeHitIndex >= this.hits.length) this.activeHitIndex = this.hits.length - 1;
			} catch (err) {
				if (seq !== this.#searchSeq) return;
				if (err instanceof DOMException && err.name === 'AbortError') return;
				this.searchError = `Semantic search failed (showing lexical results): ${
					err instanceof Error ? err.message : String(err)
				}`;
			} finally {
				if (seq === this.#searchSeq) {
					this.isEmbeddingQuery = false;
				}
			}
		};

		if (options?.debounceSemantic) {
			this.isEmbeddingQuery = false;
			this.isPendingSemantic = true;
			this.#semanticDebounceTimer = setTimeout(() => {
				this.#semanticDebounceTimer = null;
				this.isPendingSemantic = false;
				void executeSemanticMerge();
			}, SEMANTIC_DEBOUNCE_MS);
			return;
		}

		await executeSemanticMerge();
	}

	handleQueryInput(nextValue: string): void {
		this.query = nextValue;
		this.activeHitIndex = -1;
		void this.runSearch({ debounceSemantic: true });
	}

	clearQuery(): void {
		this.query = '';
		this.activeHitIndex = -1;
		void this.runSearch();
		this.searchInputEl?.focus();
	}

	setMode(mode: SearchMode): void {
		this.selectedMode = mode;
		this.activeHitIndex = -1;
		void this.runSearch();
	}

	setSubject(subject: string | null): void {
		this.selectedSubject = subject;
		this.activeHitIndex = -1;
		void this.runSearch();
	}

	openPdfHit(hit: SearchHit): void {
		if (!Object.hasOwn(this.pdfMap, hit.path)) return;
		const file = this.pdfMap[hit.path];
		const url = this.#blobUrls.getUrl(file, hit.path, hit.pageNum, {
			pagePosition: hit.pagePosition
		});
		const opened = window.open(url, '_blank', 'noopener,noreferrer');
		if (opened === null) {
			this.#showUiNotice(
				`Browser blocked opening "${hit.fileName}". Allow pop-ups for this site and try again.`
			);
		}
	}

	async copyReference(hit: SearchHit): Promise<void> {
		const ref = `${hit.fileName} p.${hit.pageNum}`;
		const copied = await copyTextToClipboard(ref);
		if (!copied) {
			this.#showUiNotice(`Could not copy "${ref}" — clipboard access was denied by the browser.`);
			return;
		}
		this.copiedKey = `${hit.fileIdx}:${hit.pageNum}`;
		if (this.#copyTimer) clearTimeout(this.#copyTimer);
		this.#copyTimer = setTimeout(() => {
			this.copiedKey = null;
		}, 1500);
	}

	async copyCommand(): Promise<void> {
		const copied = await copyTextToClipboard(this.indexCommand);
		if (!copied) {
			this.#showUiNotice('Could not copy command — clipboard access was denied by the browser.');
			return;
		}
		this.commandCopied = true;
		if (this.#cmdCopyTimer) clearTimeout(this.#cmdCopyTimer);
		this.#cmdCopyTimer = setTimeout(() => {
			this.commandCopied = false;
		}, 1500);
	}

	async #scrollActiveHitIntoView(): Promise<void> {
		await tick();
		if (this.activeHitIndex < 0 || !this.resultsListEl) return;
		const item = this.resultsListEl.children.item(this.activeHitIndex);
		if (item instanceof HTMLElement) {
			item.scrollIntoView({ block: 'nearest' });
		}
	}

	handleSearchSubmit(): void {
		if (this.activeHitIndex >= 0 && this.activeHitIndex < this.hits.length) {
			this.openPdfHit(this.hits[this.activeHitIndex]);
			return;
		}
		void this.runSearch();
	}

	handleWindowKeydown(event: KeyboardEvent): void {
		if (this.appState !== 'loaded') return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		const target = event.target as HTMLElement | null;
		if (target?.closest('[popover]:popover-open, [role="dialog"]')) return;

		const tag = target?.tagName.toLowerCase();
		const isSearchInput = target === this.searchInputEl;
		const isFormControl =
			tag === 'input' ||
			tag === 'textarea' ||
			tag === 'select' ||
			Boolean(target?.isContentEditable);
		const isInteractiveTarget =
			isFormControl ||
			Boolean(
				target?.closest('button, a[href], summary, label[for], [role="button"], [role="link"]')
			);

		if (event.key === '/' && !isFormControl) {
			if (this.searchInputEl) {
				event.preventDefault();
				this.searchInputEl.focus();
				this.searchInputEl.select();
			}
			return;
		}

		if (event.key === 'Escape' && isSearchInput) {
			event.preventDefault();
			if (this.query.length > 0) {
				this.query = '';
				this.activeHitIndex = -1;
				void this.runSearch();
			} else {
				this.activeHitIndex = -1;
				this.searchInputEl?.blur();
			}
			return;
		}

		if (
			(event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
			(!isFormControl || isSearchInput)
		) {
			if (this.hits.length === 0) return;
			event.preventDefault();
			if (event.key === 'ArrowDown') {
				this.activeHitIndex =
					this.activeHitIndex < this.hits.length - 1
						? this.activeHitIndex + 1
						: this.hits.length - 1;
			} else {
				this.activeHitIndex = this.activeHitIndex > 0 ? this.activeHitIndex - 1 : -1;
			}
			void this.#scrollActiveHitIntoView();
			return;
		}

		if (
			event.key === 'Enter' &&
			!isInteractiveTarget &&
			this.activeHitIndex >= 0 &&
			this.activeHitIndex < this.hits.length
		) {
			event.preventDefault();
			this.openPdfHit(this.hits[this.activeHitIndex]);
			return;
		}

		if (
			(event.key === 'c' || event.key === 'C') &&
			!isFormControl &&
			this.activeHitIndex >= 0 &&
			this.activeHitIndex < this.hits.length
		) {
			event.preventDefault();
			void this.copyReference(this.hits[this.activeHitIndex]);
		}
	}
}
