import {
	pipeline,
	type FeatureExtractionPipeline,
	type ProgressInfo
} from '@huggingface/transformers';
import type { ModelDtype, ModelSpec } from '../models';
import type { EmbedDevice, WorkerRequest, WorkerResponse } from './embed-client';

// CPU-oriented int8 ONNX ops (DynamicQuantizeLinear / MatMulInteger) hit slow
// CPU-fallback roundtrips under WebGPU, so run them directly on WASM SIMD.
const WASM_PREFERRED_DTYPES = new Set<ModelDtype>(['q8', 'int8', 'uint8']);

interface WorkerScope {
	postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
	addEventListener(type: 'message', listener: (event: MessageEvent<WorkerRequest>) => void): void;
}

const ctx = self as unknown as WorkerScope;

let extractor: FeatureExtractionPipeline | null = null;
let loadedModel: ModelSpec | null = null;
let loadedDevice: EmbedDevice = 'wasm';

async function supportsWebGpu(): Promise<boolean> {
	try {
		if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
		const gpu = navigator.gpu as { requestAdapter?: () => Promise<unknown> } | undefined;
		if (!gpu || typeof gpu.requestAdapter !== 'function') return false;
		return (await gpu.requestAdapter()) !== null;
	} catch {
		return false;
	}
}

function forwardProgress(info: ProgressInfo): void {
	const file = 'file' in info && typeof info.file === 'string' ? info.file : undefined;
	const progress =
		'progress' in info && typeof info.progress === 'number' ? info.progress : undefined;
	ctx.postMessage({
		type: 'progress',
		status: info.status,
		file,
		progress
	});
}

async function loadPipeline(
	model: ModelSpec,
	device: EmbedDevice
): Promise<FeatureExtractionPipeline> {
	return pipeline('feature-extraction', model.hf_repo, {
		dtype: model.dtype,
		device,
		progress_callback: forwardProgress
	});
}

const OFFLINE_SEMANTIC_MESSAGE =
	'Offline — lexical & regex ready; connect once to cache semantic model';
const OFFLINE_ERROR_RE =
	/failed to fetch|networkerror|network error|load failed|offline|enotfound|err_internet_disconnected|could not locate file/i;

function classifyInitError(err: unknown): { message: string; code: 'offline' | 'error' } {
	const rawMessage = err instanceof Error ? err.message : String(err);
	const isOffline =
		(typeof navigator !== 'undefined' && navigator.onLine === false) ||
		OFFLINE_ERROR_RE.test(rawMessage);
	if (isOffline) {
		return { code: 'offline', message: OFFLINE_SEMANTIC_MESSAGE };
	}
	return { code: 'error', message: rawMessage };
}

async function handleInit(model: ModelSpec): Promise<void> {
	if (extractor && loadedModel?.id === model.id) {
		ctx.postMessage({ type: 'ready', device: loadedDevice });
		return;
	}

	const tryWebGpu = !WASM_PREFERRED_DTYPES.has(model.dtype) && (await supportsWebGpu());
	let activeDevice: EmbedDevice;

	try {
		if (tryWebGpu) {
			try {
				extractor = await loadPipeline(model, 'webgpu');
				activeDevice = 'webgpu';
			} catch {
				extractor = await loadPipeline(model, 'wasm');
				activeDevice = 'wasm';
			}
		} else {
			extractor = await loadPipeline(model, 'wasm');
			activeDevice = 'wasm';
		}

		loadedModel = model;
		loadedDevice = activeDevice;
		ctx.postMessage({ type: 'ready', device: activeDevice });
	} catch (err) {
		extractor = null;
		loadedModel = null;
		const classified = classifyInitError(err);
		ctx.postMessage({
			type: 'error',
			message: classified.message,
			code: classified.code
		});
	}
}

async function handleEmbed(id: number, text: string): Promise<void> {
	if (!extractor || !loadedModel) {
		ctx.postMessage({
			type: 'error',
			id,
			message: 'Embedding model is not initialized.'
		});
		return;
	}

	try {
		const start = performance.now();
		const input = `${loadedModel.prefixes.query}${text}`;
		const output = await extractor(input, {
			pooling: loadedModel.pooling,
			normalize: loadedModel.normalize
		});
		const rawData = output.data;
		const vector =
			rawData instanceof Float32Array
				? new Float32Array(rawData)
				: Float32Array.from(rawData as ArrayLike<number>);
		const elapsedMs = performance.now() - start;

		ctx.postMessage(
			{
				type: 'embedding',
				id,
				vector,
				elapsedMs
			},
			[vector.buffer]
		);
	} catch (err) {
		ctx.postMessage({
			type: 'error',
			id,
			message: err instanceof Error ? err.message : String(err)
		});
	}
}

async function handleMessage(request: WorkerRequest): Promise<void> {
	if (request.type === 'init') {
		await handleInit(request.model);
		return;
	}
	await handleEmbed(request.id, request.text);
}

ctx.addEventListener('message', (event) => {
	void handleMessage(event.data);
});
