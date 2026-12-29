import type { ModelSpec } from '../models';

export type EmbedDevice = 'webgpu' | 'wasm';

export type EmbedClientStatus = 'idle' | 'loading' | 'ready' | 'error';

export type WorkerRequest =
	{ type: 'init'; model: ModelSpec } | { type: 'embed'; id: number; text: string };

export interface EmbedProgressEvent {
	type: 'progress';
	status: string;
	file?: string;
	progress?: number;
}

export type WorkerResponse =
	| EmbedProgressEvent
	| { type: 'ready'; device: EmbedDevice }
	| { type: 'embedding'; id: number; vector: Float32Array; elapsedMs: number }
	| { type: 'error'; id?: number; message: string; code?: 'offline' | 'error' };

export interface EmbedResult {
	vector: Float32Array;
	elapsedMs: number;
}

export type EmbedProgressListener = (event: EmbedProgressEvent) => void;

interface PendingEmbed {
	id: number;
	resolve: (result: EmbedResult) => void;
	reject: (error: Error) => void;
}

export class EmbedClient {
	private worker: Worker | null = null;
	private nextRequestId = 1;
	private pendingEmbed: PendingEmbed | null = null;
	private initPromise: Promise<EmbedDevice> | null = null;
	private resolveInit: ((device: EmbedDevice) => void) | null = null;
	private rejectInit: ((error: Error) => void) | null = null;
	private activeModelId: string | null = null;
	private progressListeners = new Set<EmbedProgressListener>();

	public status: EmbedClientStatus = 'idle';
	public device: EmbedDevice | null = null;
	public error: string | null = null;
	public isOfflineError = false;

	onProgress(listener: EmbedProgressListener): () => void {
		this.progressListeners.add(listener);
		return () => {
			this.progressListeners.delete(listener);
		};
	}

	init(model: ModelSpec): Promise<EmbedDevice> {
		if (this.status === 'ready' && this.device && this.activeModelId === model.id) {
			return Promise.resolve(this.device);
		}
		if (this.status === 'loading' && this.initPromise && this.activeModelId === model.id) {
			return this.initPromise;
		}

		this.dispose();

		this.status = 'loading';
		this.error = null;
		this.isOfflineError = false;
		this.activeModelId = model.id;

		const worker = new Worker(new URL('./embed.worker.ts', import.meta.url), { type: 'module' });
		this.worker = worker;

		this.initPromise = new Promise<EmbedDevice>((resolve, reject) => {
			this.resolveInit = resolve;
			this.rejectInit = reject;
		});

		worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
			this.handleMessage(event.data);
		});

		worker.addEventListener('error', (event) => {
			this.failAll(new Error(event.message || 'Embedding worker failed unexpectedly.'));
		});

		worker.addEventListener('messageerror', () => {
			this.failAll(new Error('Embedding worker message failed.'));
		});

		const request: WorkerRequest = { type: 'init', model };
		worker.postMessage(request);

		return this.initPromise;
	}

	embed(text: string): Promise<EmbedResult> {
		if (!this.worker || this.status !== 'ready') {
			return Promise.reject(new Error('Embedding model is not ready.'));
		}

		// Cancel any superseded in-flight query so stale vectors never resolve out of order.
		if (this.pendingEmbed) {
			this.pendingEmbed.reject(new DOMException('Superseded by newer query.', 'AbortError'));
			this.pendingEmbed = null;
		}

		const id = this.nextRequestId++;
		return new Promise<EmbedResult>((resolve, reject) => {
			this.pendingEmbed = { id, resolve, reject };
			const request: WorkerRequest = { type: 'embed', id, text };
			this.worker?.postMessage(request);
		});
	}

	dispose(): void {
		if (this.pendingEmbed) {
			this.pendingEmbed.reject(new DOMException('Embedding client disposed.', 'AbortError'));
			this.pendingEmbed = null;
		}
		if (this.rejectInit) {
			this.rejectInit(new DOMException('Embedding client disposed.', 'AbortError'));
			this.resolveInit = null;
			this.rejectInit = null;
		}
		this.initPromise = null;

		if (this.worker) {
			this.worker.terminate();
			this.worker = null;
		}

		this.status = 'idle';
		this.device = null;
		this.error = null;
		this.isOfflineError = false;
		this.activeModelId = null;
	}

	private handleMessage(msg: WorkerResponse): void {
		if (msg.type === 'progress') {
			for (const listener of this.progressListeners) {
				listener(msg);
			}
			return;
		}

		if (msg.type === 'ready') {
			this.status = 'ready';
			this.device = msg.device;
			this.error = null;
			const resolve = this.resolveInit;
			this.resolveInit = null;
			this.rejectInit = null;
			resolve?.(msg.device);
			return;
		}

		if (msg.type === 'embedding') {
			if (this.pendingEmbed && this.pendingEmbed.id === msg.id) {
				const { resolve } = this.pendingEmbed;
				this.pendingEmbed = null;
				resolve({ vector: msg.vector, elapsedMs: msg.elapsedMs });
			}
			return;
		}

		if (msg.type === 'error') {
			const err = new Error(msg.message);
			if (msg.id !== undefined) {
				if (this.pendingEmbed && this.pendingEmbed.id === msg.id) {
					const { reject } = this.pendingEmbed;
					this.pendingEmbed = null;
					reject(err);
				}
				return;
			}
			this.isOfflineError = msg.code === 'offline';
			this.failAll(err);
		}
	}

	private failAll(err: Error): void {
		this.status = 'error';
		this.error = err.message;

		if (this.worker) {
			this.worker.terminate();
			this.worker = null;
		}

		if (this.rejectInit) {
			const reject = this.rejectInit;
			this.resolveInit = null;
			this.rejectInit = null;
			reject(err);
		}

		if (this.pendingEmbed) {
			const { reject } = this.pendingEmbed;
			this.pendingEmbed = null;
			reject(err);
		}
	}
}
