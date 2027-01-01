export {
	DEFAULT_MODEL_ID,
	getModelSpec,
	MODELS_REGISTRY,
	type ModelDtype,
	type ModelPooling,
	type ModelSpec,
	type ModelsRegistry
} from './models';

export {
	FLAG_GZIP_PAYLOAD,
	FLAG_VECTORS_PRESENT,
	getSubject,
	parsePointer,
	POINTER_MAGIC,
	SUPPORTED_CONTAINER_VERSION,
	SUPPORTED_SCHEMA_VERSION,
	type ParsedPointer,
	type ParsedPointerInvalid,
	type ParsedPointerOk,
	type ParsedPointerSchemaMismatch,
	type PointerChunkTuple,
	type PointerFileEntry,
	type PointerFileStatus,
	type PointerHeader,
	type PointerPageTuple,
	type PointerPayload
} from './pointer';

export {
	buildPdfFragment,
	computeFastHash,
	createBlobUrlManager,
	detectDrift,
	extractSubjectCounts,
	extractSubjects,
	isHiddenOrIgnored,
	loadFromDirectoryEntry,
	loadFromDirectoryHandle,
	loadFromFileList,
	normalizePosixPath,
	shouldShowSubjectRail,
	type BlobUrlManager,
	type DetectDriftOptions,
	type DriftReport,
	type FolderPdf,
	type LoadedFolder,
	type PdfOpenOptions,
	type SubjectCount
} from './folder';

export {
	clearLastFolderHandle,
	loadLastFolderHandle,
	saveLastFolderHandle,
	verifyReadPermission,
	type SavedFolderEntry
} from './folder-store';

export {
	computePagePosition,
	getFileName,
	type MatchSpan,
	type PageArea,
	type ResolvedSearchMode,
	type SearchHit,
	type SearchMode,
	type SearchOptions,
	type SearchResult,
	type SearchSource
} from './search/types';

export { detectSearchMode, parseRegexQuery } from './search/router';
export {
	buildChunkSnippet,
	buildLineSnippet,
	splitHighlights,
	type HighlightSegment,
	type SnippetResult
} from './search/snippet';
export { searchRegex, type RegexSearchOptions } from './search/regex';
export { Bm25Index, foldText } from './search/bm25';
export { searchVectors, type VectorSearchOptions } from './search/vector';
export { mergeHybridRrf, type HybridMergeOptions } from './search/hybrid';

export {
	EmbedClient,
	type EmbedClientStatus,
	type EmbedDevice,
	type EmbedProgressEvent,
	type EmbedProgressListener,
	type EmbedResult,
	type WorkerRequest,
	type WorkerResponse
} from './worker/embed-client';
