const DB_NAME = 'punteria-folder-store';
const DB_VERSION = 1;
const STORE_NAME = 'handles';
const LAST_FOLDER_KEY = 'last-folder';

export interface SavedFolderEntry {
	handle: FileSystemDirectoryHandle;
	name: string;
	savedAt: number;
}

interface PermissionedDirectoryHandle extends FileSystemDirectoryHandle {
	queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
	requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

function getIndexedDb(idb?: IDBFactory | null): IDBFactory | null {
	if (idb !== undefined) return idb;
	if (typeof indexedDB === 'undefined') return null;
	return indexedDB;
}

function openDatabase(idb: IDBFactory): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = idb.open(DB_NAME, DB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(STORE_NAME)) {
				db.createObjectStore(STORE_NAME);
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB.'));
	});
}

function runTransaction<T>(
	db: IDBDatabase,
	mode: IDBTransactionMode,
	op: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	return new Promise((resolve, reject) => {
		const tx = db.transaction(STORE_NAME, mode);
		const store = tx.objectStore(STORE_NAME);
		const req = op(store);
		let result: T;
		req.onsuccess = () => {
			result = req.result;
		};
		req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
		tx.oncomplete = () => resolve(result);
		tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
		tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
	});
}

function isValidDirectoryHandle(value: unknown): value is FileSystemDirectoryHandle {
	return (
		typeof value === 'object' &&
		value !== null &&
		'kind' in value &&
		(value as { kind?: unknown }).kind === 'directory' &&
		'entries' in value &&
		typeof (value as { entries?: unknown }).entries === 'function'
	);
}

export async function saveLastFolderHandle(
	handle: FileSystemDirectoryHandle,
	idb?: IDBFactory | null
): Promise<boolean> {
	const factory = getIndexedDb(idb);
	if (!factory) return false;

	let db: IDBDatabase | null = null;
	try {
		db = await openDatabase(factory);
		const record: SavedFolderEntry = {
			handle,
			name: handle.name || '',
			savedAt: Date.now()
		};
		await runTransaction(db, 'readwrite', (store) => store.put(record, LAST_FOLDER_KEY));
		return true;
	} catch {
		return false;
	} finally {
		db?.close();
	}
}

export async function loadLastFolderHandle(
	idb?: IDBFactory | null
): Promise<SavedFolderEntry | null> {
	const factory = getIndexedDb(idb);
	if (!factory) return null;

	let db: IDBDatabase | null = null;
	try {
		db = await openDatabase(factory);
		const raw = await runTransaction<unknown>(db, 'readonly', (store) =>
			store.get(LAST_FOLDER_KEY)
		);
		if (
			typeof raw === 'object' &&
			raw !== null &&
			'handle' in raw &&
			isValidDirectoryHandle(raw.handle)
		) {
			const record = raw as {
				handle: FileSystemDirectoryHandle;
				name?: unknown;
				savedAt?: unknown;
			};
			return {
				handle: record.handle,
				name:
					typeof record.name === 'string' && record.name ? record.name : record.handle.name || '',
				savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0
			};
		}
		return null;
	} catch {
		return null;
	} finally {
		db?.close();
	}
}

export async function clearLastFolderHandle(idb?: IDBFactory | null): Promise<boolean> {
	const factory = getIndexedDb(idb);
	if (!factory) return false;

	let db: IDBDatabase | null = null;
	try {
		db = await openDatabase(factory);
		await runTransaction(db, 'readwrite', (store) => store.delete(LAST_FOLDER_KEY));
		return true;
	} catch {
		return false;
	} finally {
		db?.close();
	}
}

export async function verifyReadPermission(
	handle: FileSystemDirectoryHandle,
	requestIfNeeded: boolean
): Promise<'granted' | 'prompt' | 'denied'> {
	const permHandle = handle as PermissionedDirectoryHandle;
	try {
		if (typeof permHandle.queryPermission === 'function') {
			const current = await permHandle.queryPermission({ mode: 'read' });
			if (current === 'granted') return 'granted';
			if (!requestIfNeeded) return current;
		} else if (!requestIfNeeded) {
			return 'prompt';
		}

		if (typeof permHandle.requestPermission === 'function') {
			return await permHandle.requestPermission({ mode: 'read' });
		}

		return 'granted';
	} catch {
		return 'denied';
	}
}
