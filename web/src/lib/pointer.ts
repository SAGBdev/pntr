import { getModelSpec, type ModelSpec } from './models';

export const POINTER_MAGIC = 'PNTR';
export const SUPPORTED_CONTAINER_VERSION = 1;
export const SUPPORTED_SCHEMA_VERSION = 1;
export const FLAG_GZIP_PAYLOAD = 1;
export const FLAG_VECTORS_PRESENT = 2;

const PREAMBLE_BYTES = 24;
const textDecoder = new TextDecoder('utf-8');

export type PointerFileStatus = 'ok' | 'partial_scanned' | 'scanned' | 'error';

export interface PointerFileEntry {
	path: string;
	size: number;
	fast_hash: string;
	page_count: number;
	scanned_pages: number[];
	status: PointerFileStatus;
}

export type PointerPageTuple = [fileIdx: number, pageNum: number, text: string];

export type PointerChunkTuple = [pageIdx: number, charStart: number, charEnd: number];

export interface PointerHeader {
	schema_version: number;
	indexer_version: string;
	generated_at: string;
	model: {
		provider: string;
		id: string;
		dtype: string;
		dims: number;
		pooling: string;
		normalize: boolean;
	};
	stats: {
		file_count: number;
		scanned_file_count: number;
		page_count: number;
		chunk_count: number;
	};
	quantization: {
		scheme: string;
		scales_dtype: string;
	};
}

export interface PointerPayload {
	files: PointerFileEntry[];
	pages: PointerPageTuple[];
	chunks: PointerChunkTuple[];
}

export interface ParsedPointerInvalid {
	status: 'invalid';
	reason: string;
}

export interface ParsedPointerSchemaMismatch {
	status: 'schema_mismatch';
	reason: string;
	containerVersion?: number;
	schemaVersion?: number;
	header?: PointerHeader;
}

export interface ParsedPointerOk {
	status: 'ok';
	header: PointerHeader;
	payload: PointerPayload;
	scales: Float32Array;
	vectors: Int8Array;
	modelSupported: boolean;
	modelSpec: ModelSpec | null;
	dims: number;
}

export type ParsedPointer = ParsedPointerInvalid | ParsedPointerSchemaMismatch | ParsedPointerOk;

export function getSubject(posixPath: string): string {
	const slashIdx = posixPath.indexOf('/');
	return slashIdx === -1 ? '(root)' : posixPath.slice(0, slashIdx);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidHeader(value: unknown): value is PointerHeader {
	if (!isObject(value)) return false;
	if (typeof value.schema_version !== 'number') return false;
	if (!isObject(value.model)) return false;
	if (typeof value.model.id !== 'string' || typeof value.model.dims !== 'number') return false;
	if (!isObject(value.stats)) return false;
	if (typeof value.stats.chunk_count !== 'number') return false;
	return true;
}

function isValidPayload(value: unknown): value is PointerPayload {
	if (!isObject(value)) return false;
	return Array.isArray(value.files) && Array.isArray(value.pages) && Array.isArray(value.chunks);
}

async function decodePayloadBytes(bytes: Uint8Array, gzipped: boolean): Promise<string> {
	if (!gzipped) {
		return textDecoder.decode(bytes);
	}
	const copy = new Uint8Array(bytes);
	const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Response(stream).text();
}

export async function parsePointer(buffer: ArrayBuffer): Promise<ParsedPointer> {
	if (buffer.byteLength < PREAMBLE_BYTES) {
		return {
			status: 'invalid',
			reason: `File too small (${buffer.byteLength} bytes); expected at least ${PREAMBLE_BYTES} bytes.`
		};
	}

	const view = new DataView(buffer);
	const magic = String.fromCharCode(
		view.getUint8(0),
		view.getUint8(1),
		view.getUint8(2),
		view.getUint8(3)
	);
	if (magic !== POINTER_MAGIC) {
		return {
			status: 'invalid',
			reason: `Invalid magic bytes (${JSON.stringify(magic)}); expected "${POINTER_MAGIC}".`
		};
	}

	const containerVersion = view.getUint16(4, true);
	const flags = view.getUint16(6, true);
	const headerLen = view.getUint32(8, true);
	const payloadLen = view.getUint32(12, true);
	const vectorsLen = view.getUint32(16, true);

	if (containerVersion !== SUPPORTED_CONTAINER_VERSION) {
		return {
			status: 'schema_mismatch',
			containerVersion,
			reason: `Unsupported container version ${containerVersion}; expected ${SUPPORTED_CONTAINER_VERSION}.`
		};
	}

	if (headerLen > buffer.byteLength - PREAMBLE_BYTES) {
		return {
			status: 'invalid',
			reason: `Truncated header section: declared ${headerLen} bytes, only ${buffer.byteLength - PREAMBLE_BYTES} available.`
		};
	}
	const headerEnd = PREAMBLE_BYTES + headerLen;

	if (payloadLen > buffer.byteLength - headerEnd) {
		return {
			status: 'invalid',
			reason: `Truncated payload section: declared ${payloadLen} bytes, only ${buffer.byteLength - headerEnd} available.`
		};
	}
	const payloadEnd = headerEnd + payloadLen;
	const vectorsOffset = (payloadEnd + 3) & ~3;

	if (vectorsOffset % 4 !== 0 || vectorsOffset > buffer.byteLength) {
		return {
			status: 'invalid',
			reason: `Invalid vectors offset (${vectorsOffset}) for buffer length ${buffer.byteLength}.`
		};
	}

	if (vectorsOffset + vectorsLen !== buffer.byteLength) {
		return {
			status: 'invalid',
			reason: `Size mismatch: expected ${vectorsOffset + vectorsLen} bytes, got ${buffer.byteLength}.`
		};
	}

	let parsedHeader: unknown;
	try {
		const headerJson = textDecoder.decode(new Uint8Array(buffer, PREAMBLE_BYTES, headerLen));
		parsedHeader = JSON.parse(headerJson);
	} catch (err) {
		return {
			status: 'invalid',
			reason: `Failed to parse header JSON: ${err instanceof Error ? err.message : String(err)}`
		};
	}

	if (!isValidHeader(parsedHeader)) {
		return {
			status: 'invalid',
			reason: 'Header JSON is missing required fields.'
		};
	}

	if (parsedHeader.schema_version !== SUPPORTED_SCHEMA_VERSION) {
		return {
			status: 'schema_mismatch',
			containerVersion,
			schemaVersion: parsedHeader.schema_version,
			header: parsedHeader,
			reason: `Unsupported schema version ${parsedHeader.schema_version}; expected ${SUPPORTED_SCHEMA_VERSION}.`
		};
	}

	const isGzipped = (flags & FLAG_GZIP_PAYLOAD) !== 0;
	const hasVectors = (flags & FLAG_VECTORS_PRESENT) !== 0;

	let parsedPayload: unknown;
	try {
		const payloadBytes = new Uint8Array(buffer, headerEnd, payloadLen);
		const payloadJson = await decodePayloadBytes(payloadBytes, isGzipped);
		parsedPayload = JSON.parse(payloadJson);
	} catch (err) {
		return {
			status: 'invalid',
			reason: `Failed to decode payload JSON: ${err instanceof Error ? err.message : String(err)}`
		};
	}

	if (!isValidPayload(parsedPayload)) {
		return {
			status: 'invalid',
			reason: 'Payload JSON is missing required files, pages, or chunks arrays.'
		};
	}

	const chunkCount = parsedPayload.chunks.length;
	const dims = parsedHeader.model.dims;

	let scales: Float32Array;
	let vectors: Int8Array;

	if (hasVectors) {
		if (!Number.isInteger(dims) || dims <= 0) {
			return {
				status: 'invalid',
				reason: `Invalid vector dimensions (${dims}).`
			};
		}
		const expectedVectorsLen = chunkCount * 4 + chunkCount * dims;
		if (vectorsLen !== expectedVectorsLen) {
			return {
				status: 'invalid',
				reason: `Vectors length mismatch: expected ${expectedVectorsLen} bytes for ${chunkCount} chunks x ${dims} dims, got ${vectorsLen}.`
			};
		}
		scales = new Float32Array(buffer, vectorsOffset, chunkCount);
		vectors = new Int8Array(buffer, vectorsOffset + chunkCount * 4, chunkCount * dims);
	} else {
		if (vectorsLen !== 0) {
			return {
				status: 'invalid',
				reason: `Vectors flag is clear but vectors_len is ${vectorsLen} (expected 0).`
			};
		}
		scales = new Float32Array(0);
		vectors = new Int8Array(0);
	}

	const modelSpec = getModelSpec(parsedHeader.model.id);
	const modelSupported = hasVectors && modelSpec !== null && modelSpec.dims === dims;

	return {
		status: 'ok',
		header: parsedHeader,
		payload: parsedPayload,
		scales,
		vectors,
		modelSupported,
		modelSpec,
		dims
	};
}
