import { describe, expect, it, vi } from 'vitest';
import {
	clearLastFolderHandle,
	loadLastFolderHandle,
	saveLastFolderHandle,
	verifyReadPermission
} from './folder-store';

function createFakeIndexedDb(): IDBFactory {
	const stores = new Map<string, Map<IDBValidKey, unknown>>();

	function makeRequest<T>(executor: () => T, onComplete?: () => void): IDBRequest<T> {
		const req = {
			result: undefined as unknown as T,
			error: null as DOMException | null,
			onsuccess: null as ((ev: Event) => void) | null,
			onerror: null as ((ev: Event) => void) | null
		};
		queueMicrotask(() => {
			try {
				req.result = executor();
				req.onsuccess?.(new Event('success'));
				onComplete?.();
			} catch (err) {
				req.error = err as DOMException;
				req.onerror?.(new Event('error'));
			}
		});
		return req as unknown as IDBRequest<T>;
	}

	const db = {
		objectStoreNames: {
			contains: (name: string) => stores.has(name)
		},
		createObjectStore: (name: string) => {
			if (!stores.has(name)) {
				stores.set(name, new Map());
			}
			return {} as IDBObjectStore;
		},
		transaction: (storeName: string) => {
			const tx = {
				error: null as DOMException | null,
				oncomplete: null as ((ev: Event) => void) | null,
				onerror: null as ((ev: Event) => void) | null,
				onabort: null as ((ev: Event) => void) | null,
				objectStore: () => {
					const map = stores.get(storeName)!;
					const wrap = <T>(fn: () => T): IDBRequest<T> =>
						makeRequest(fn, () => queueMicrotask(() => tx.oncomplete?.(new Event('complete'))));
					return {
						put: (value: unknown, key: IDBValidKey) =>
							wrap(() => {
								map.set(key, value);
								return key;
							}),
						get: (key: IDBValidKey) => wrap(() => map.get(key)),
						delete: (key: IDBValidKey) =>
							wrap(() => {
								map.delete(key);
								return undefined;
							})
					} as unknown as IDBObjectStore;
				}
			};
			return tx as unknown as IDBTransaction;
		},
		close: vi.fn()
	} as unknown as IDBDatabase;

	return {
		open: () => {
			const req = {
				result: db,
				error: null as DOMException | null,
				onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
				onsuccess: null as ((ev: Event) => void) | null,
				onerror: null as ((ev: Event) => void) | null
			};
			queueMicrotask(() => {
				if (!stores.has('handles')) {
					req.onupgradeneeded?.({} as IDBVersionChangeEvent);
				}
				req.onsuccess?.(new Event('success'));
			});
			return req as unknown as IDBOpenDBRequest;
		}
	} as unknown as IDBFactory;
}

function makeFakeHandle(
	name: string,
	perms?: {
		query?: PermissionState;
		request?: PermissionState;
	}
): FileSystemDirectoryHandle {
	return {
		kind: 'directory',
		name,
		entries: async function* () {},
		queryPermission: perms?.query ? vi.fn(() => Promise.resolve(perms.query!)) : undefined,
		requestPermission: perms?.request ? vi.fn(() => Promise.resolve(perms.request!)) : undefined
	} as unknown as FileSystemDirectoryHandle;
}

describe('folder-store', () => {
	it('saves, loads, and clears a directory handle via IndexedDB', async () => {
		const idb = createFakeIndexedDb();
		expect(await loadLastFolderHandle(idb)).toBeNull();

		const handle = makeFakeHandle('Algebra-2026');
		expect(await saveLastFolderHandle(handle, idb)).toBe(true);

		const loaded = await loadLastFolderHandle(idb);
		expect(loaded).not.toBeNull();
		expect(loaded?.name).toBe('Algebra-2026');
		expect(loaded?.handle).toBe(handle);
		expect(loaded?.savedAt).toBeGreaterThan(0);

		expect(await clearLastFolderHandle(idb)).toBe(true);
		expect(await loadLastFolderHandle(idb)).toBeNull();
	});

	it('degrades gracefully when IndexedDB is unavailable', async () => {
		const handle = makeFakeHandle('Notes');
		expect(await saveLastFolderHandle(handle, null)).toBe(false);
		expect(await loadLastFolderHandle(null)).toBeNull();
		expect(await clearLastFolderHandle(null)).toBe(false);
	});

	it('checks and requests read permission safely', async () => {
		const granted = makeFakeHandle('A', { query: 'granted' });
		expect(await verifyReadPermission(granted, false)).toBe('granted');

		const promptThenGranted = makeFakeHandle('B', { query: 'prompt', request: 'granted' });
		expect(await verifyReadPermission(promptThenGranted, false)).toBe('prompt');
		expect(await verifyReadPermission(promptThenGranted, true)).toBe('granted');

		const promptThenDenied = makeFakeHandle('C', { query: 'prompt', request: 'denied' });
		expect(await verifyReadPermission(promptThenDenied, true)).toBe('denied');
	});
});
