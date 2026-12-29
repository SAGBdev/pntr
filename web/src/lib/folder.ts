import { getSubject, type PointerFileEntry, type PointerPayload } from './pointer';

const FULL_HASH_THRESHOLD = 131_072; // 128 KiB
const EDGE_HASH_BYTES = 65_536; // 64 KiB

export interface FolderPdf {
	path: string;
	size: number;
	file: File;
}

export interface LoadedFolder {
	name: string;
	pointerFile: File | null;
	pdfs: FolderPdf[];
}

export interface DriftReport {
	added: string[];
	modified: string[];
	deleted: string[];
}

export interface PdfOpenOptions {
	pagePosition?: number;
}

export interface BlobUrlManager {
	getUrl(file: File, path: string, pageNum?: number, options?: PdfOpenOptions): string;
	revokeAll(): void;
}

interface ReadableFileHandle {
	readonly kind: 'file';
	readonly name: string;
	getFile(): Promise<File>;
}

interface ReadableDirectoryHandle {
	readonly kind: 'directory';
	readonly name: string;
	entries(): AsyncIterable<[string, ReadableDirectoryHandle | ReadableFileHandle]>;
}

function comparePaths(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizePosixPath(path: string): string {
	let normalized = path.replaceAll('\\', '/').normalize('NFC');
	while (normalized.startsWith('./') || normalized.startsWith('/')) {
		normalized = normalized.startsWith('./') ? normalized.slice(2) : normalized.slice(1);
	}
	return normalized;
}

export function isHiddenOrIgnored(relPath: string): boolean {
	const normalized = normalizePosixPath(relPath);
	if (normalized === '') return true;
	if (normalized === '.pntr') return false;

	const segments = normalized.split('/');
	for (const seg of segments) {
		if (seg === '' || seg.startsWith('.')) return true;
	}

	const fileName = segments[segments.length - 1];
	return fileName.toLowerCase() === 'desktop.ini';
}

export function loadFromFileList(fileList: FileList | File[]): LoadedFolder {
	const files = Array.from(fileList);
	let folderName = '';
	let pointerFile: File | null = null;
	const pdfs: FolderPdf[] = [];

	for (const file of files) {
		const rawPath = file.webkitRelativePath || file.name;
		const normalized = normalizePosixPath(rawPath);
		const slashIdx = normalized.indexOf('/');

		let relPath: string;
		if (slashIdx !== -1 && file.webkitRelativePath) {
			if (folderName === '') {
				folderName = normalized.slice(0, slashIdx);
			}
			relPath = normalized.slice(slashIdx + 1);
		} else {
			relPath = normalized;
		}

		if (relPath === '.pntr') {
			pointerFile = file;
			continue;
		}

		if (isHiddenOrIgnored(relPath)) continue;

		if (relPath.toLowerCase().endsWith('.pdf')) {
			pdfs.push({ path: relPath, size: file.size, file });
		}
	}

	pdfs.sort((a, b) => comparePaths(a.path, b.path));

	return { name: folderName, pointerFile, pdfs };
}

export async function loadFromDirectoryHandle(
	handle: FileSystemDirectoryHandle
): Promise<LoadedFolder> {
	const root = handle as unknown as ReadableDirectoryHandle;
	let pointerFile: File | null = null;
	const pdfs: FolderPdf[] = [];

	async function walk(dir: ReadableDirectoryHandle, prefix: string): Promise<void> {
		for await (const [entryName, entry] of dir.entries()) {
			const relPath = prefix === '' ? entryName : `${prefix}/${entryName}`;
			if (entry.kind === 'directory') {
				if (entryName.startsWith('.')) continue;
				await walk(entry, relPath);
				continue;
			}

			if (relPath === '.pntr') {
				pointerFile = await entry.getFile();
				continue;
			}

			if (isHiddenOrIgnored(relPath)) continue;

			if (entryName.toLowerCase().endsWith('.pdf')) {
				const file = await entry.getFile();
				pdfs.push({ path: normalizePosixPath(relPath), size: file.size, file });
			}
		}
	}

	await walk(root, '');
	pdfs.sort((a, b) => comparePaths(a.path, b.path));

	return { name: root.name, pointerFile, pdfs };
}

function bytesToHex(bytes: ArrayBuffer): string {
	const view = new Uint8Array(bytes);
	let hex = '';
	for (let i = 0; i < view.length; i++) {
		hex += view[i].toString(16).padStart(2, '0');
	}
	return hex;
}

export async function computeFastHash(file: File): Promise<string> {
	let payload: ArrayBuffer;
	if (file.size <= FULL_HASH_THRESHOLD) {
		payload = await file.arrayBuffer();
	} else {
		const [firstBuf, lastBuf] = await Promise.all([
			file.slice(0, EDGE_HASH_BYTES).arrayBuffer(),
			file.slice(file.size - EDGE_HASH_BYTES, file.size).arrayBuffer()
		]);
		const combined = new Uint8Array(EDGE_HASH_BYTES * 2);
		combined.set(new Uint8Array(firstBuf), 0);
		combined.set(new Uint8Array(lastBuf), EDGE_HASH_BYTES);
		payload = combined.buffer;
	}

	const digest = await crypto.subtle.digest('SHA-256', payload);
	return bytesToHex(digest);
}

export async function detectDrift(
	folder: LoadedFolder,
	payload: PointerPayload
): Promise<DriftReport> {
	const indexed = new Map<string, PointerFileEntry>();
	for (const entry of payload.files) {
		indexed.set(normalizePosixPath(entry.path), entry);
	}

	const seen = new Set<string>();
	const added: string[] = [];
	const modified: string[] = [];

	for (const pdf of folder.pdfs) {
		const normalized = normalizePosixPath(pdf.path);
		const entry = indexed.get(normalized);
		if (!entry) {
			added.push(normalized);
			continue;
		}
		seen.add(normalized);
		if (pdf.size !== entry.size) {
			modified.push(normalized);
			continue;
		}
		const hash = await computeFastHash(pdf.file);
		if (hash !== entry.fast_hash.toLowerCase()) {
			modified.push(normalized);
		}
	}

	const deleted: string[] = [];
	for (const path of indexed.keys()) {
		if (!seen.has(path)) {
			deleted.push(path);
		}
	}

	added.sort(comparePaths);
	modified.sort(comparePaths);
	deleted.sort(comparePaths);

	return { added, modified, deleted };
}

export function extractSubjects(files: PointerFileEntry[]): string[] {
	const subjects = new Set<string>();
	for (const file of files) {
		subjects.add(getSubject(normalizePosixPath(file.path)));
	}
	return Array.from(subjects).sort(comparePaths);
}

export function buildPdfFragment(pageNum: number, options?: PdfOpenOptions): string {
	const pos = options?.pagePosition;
	if (typeof pos === 'number' && Number.isFinite(pos) && pos > 0.15) {
		const approxTop = Math.max(0, Math.round(Math.min(1, pos) * 700 - 80));
		return `#page=${pageNum}&view=FitH,${approxTop}`;
	}
	return `#page=${pageNum}&view=FitH`;
}

export function createBlobUrlManager(): BlobUrlManager {
	const urls = new Map<string, string>();

	return {
		getUrl(file: File, path: string, pageNum?: number, options?: PdfOpenOptions): string {
			const key = normalizePosixPath(path);
			let baseUrl = urls.get(key);
			if (!baseUrl) {
				baseUrl = URL.createObjectURL(file);
				urls.set(key, baseUrl);
			}
			return pageNum !== undefined ? `${baseUrl}${buildPdfFragment(pageNum, options)}` : baseUrl;
		},
		revokeAll(): void {
			for (const url of urls.values()) {
				URL.revokeObjectURL(url);
			}
			urls.clear();
		}
	};
}
