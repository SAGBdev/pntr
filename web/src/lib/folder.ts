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
	ignoreFile?: File | null;
	pdfs: FolderPdf[];
}

export interface IgnoreRule {
	dirRegex: RegExp;
	fileRegex: RegExp;
}

export interface DriftReport {
	added: string[];
	modified: string[];
	deleted: string[];
}

export interface DetectDriftOptions {
	signal?: AbortSignal;
	concurrency?: number;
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

interface ReadableFileSystemEntryBase {
	readonly isFile: boolean;
	readonly isDirectory: boolean;
	readonly name: string;
}

interface ReadableFileSystemFileEntry extends ReadableFileSystemEntryBase {
	readonly isFile: true;
	readonly isDirectory: false;
	file(successCallback: (file: File) => void, errorCallback?: (error: DOMException) => void): void;
}

interface ReadableFileSystemDirectoryReader {
	readEntries(
		successCallback: (entries: ReadableFileSystemEntry[]) => void,
		errorCallback?: (error: DOMException) => void
	): void;
}

interface ReadableFileSystemDirectoryEntry extends ReadableFileSystemEntryBase {
	readonly isFile: false;
	readonly isDirectory: true;
	createReader(): ReadableFileSystemDirectoryReader;
}

type ReadableFileSystemEntry = ReadableFileSystemFileEntry | ReadableFileSystemDirectoryEntry;

async function finalizeLoadedFolder(
	name: string,
	pointerFile: File | null,
	ignoreFile: File | null,
	pdfs: FolderPdf[]
): Promise<LoadedFolder> {
	const rules = await readIgnoreRules(ignoreFile);
	const filteredPdfs =
		rules.length > 0 ? pdfs.filter((pdf) => !isPathExcluded(pdf.path, rules, false)) : pdfs;
	filteredPdfs.sort((a, b) => comparePaths(a.path, b.path));

	return { name, pointerFile, ignoreFile, pdfs: filteredPdfs };
}

function readEntryFile(entry: ReadableFileSystemFileEntry): Promise<File> {
	return new Promise((resolve, reject) => {
		entry.file(resolve, (err) => reject(err ?? new Error(`Failed to read "${entry.name}".`)));
	});
}

function readAllDirectoryEntries(
	reader: ReadableFileSystemDirectoryReader
): Promise<ReadableFileSystemEntry[]> {
	return new Promise((resolve, reject) => {
		const collected: ReadableFileSystemEntry[] = [];
		const readBatch = (): void => {
			reader.readEntries(
				(batch) => {
					if (batch.length === 0) {
						resolve(collected);
						return;
					}
					collected.push(...batch);
					readBatch();
				},
				(err) => reject(err ?? new Error('Failed to read dropped directory entries.'))
			);
		};
		readBatch();
	});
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

function escapeRegexChar(ch: string): string {
	return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileGlobBody(pattern: string): string {
	let out = '';
	let i = 0;
	const len = pattern.length;
	while (i < len) {
		if (pattern.slice(i, i + 3) === '**/') {
			out += '(?:.*/)?';
			i += 3;
		} else if (i + 3 === len && pattern.slice(i, i + 3) === '/**') {
			out += '/.*';
			i += 3;
		} else if (pattern.slice(i, i + 2) === '**') {
			out += '.*';
			i += 2;
		} else if (pattern[i] === '*') {
			out += '[^/]*';
			i += 1;
		} else if (pattern[i] === '?') {
			out += '[^/]';
			i += 1;
		} else {
			out += escapeRegexChar(pattern[i]);
			i += 1;
		}
	}
	return out;
}

export function parseIgnoreText(text: string): string[] {
	const patterns: string[] = [];
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line === '' || line.startsWith('#')) continue;
		patterns.push(line);
	}
	return patterns;
}

export function compileIgnorePatterns(patterns: readonly string[]): IgnoreRule[] {
	const rules: IgnoreRule[] = [];
	for (const raw of patterns) {
		let pattern = raw.trim().replaceAll('\\', '/').normalize('NFC');
		if (pattern === '' || pattern.startsWith('#')) continue;
		while (pattern.startsWith('./')) {
			pattern = pattern.slice(2);
		}
		const dirOnly = pattern.endsWith('/');
		if (dirOnly) {
			pattern = pattern.replace(/\/+$/, '');
		}
		const anchored = pattern.startsWith('/');
		if (anchored) {
			pattern = pattern.replace(/^\/+/, '');
		}
		if (pattern === '') continue;
		const hasSlash = pattern.includes('/');
		const prefix = anchored || hasSlash ? '^' : '^(?:.*/)?';
		const body = compileGlobBody(pattern);
		if (dirOnly) {
			rules.push({
				dirRegex: new RegExp(`${prefix}${body}(?:/.*)?$`),
				fileRegex: new RegExp(`${prefix}${body}/.*$`)
			});
		} else {
			const both = new RegExp(`${prefix}${body}(?:/.*)?$`);
			rules.push({ dirRegex: both, fileRegex: both });
		}
	}
	return rules;
}

export function isPathExcluded(
	relPath: string,
	rules: readonly IgnoreRule[],
	isDir = false
): boolean {
	if (rules.length === 0) return false;
	const normalized = normalizePosixPath(relPath);
	if (normalized === '') return false;
	for (const rule of rules) {
		const regex = isDir ? rule.dirRegex : rule.fileRegex;
		if (regex.test(normalized)) return true;
	}
	return false;
}

async function readIgnoreRules(ignoreFile: File | null | undefined): Promise<IgnoreRule[]> {
	if (!ignoreFile) return [];
	try {
		const text = await ignoreFile.text();
		return compileIgnorePatterns(parseIgnoreText(text));
	} catch {
		return [];
	}
}

export function loadFromFileList(fileList: FileList | File[]): LoadedFolder {
	const files = Array.from(fileList);
	let folderName = '';
	let pointerFile: File | null = null;
	let ignoreFile: File | null = null;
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

		if (relPath === '.pntrignore') {
			ignoreFile = file;
			continue;
		}

		if (isHiddenOrIgnored(relPath)) continue;

		if (relPath.toLowerCase().endsWith('.pdf')) {
			pdfs.push({ path: relPath, size: file.size, file });
		}
	}

	pdfs.sort((a, b) => comparePaths(a.path, b.path));

	return { name: folderName, pointerFile, ignoreFile, pdfs };
}

export async function loadFromDirectoryHandle(
	handle: FileSystemDirectoryHandle
): Promise<LoadedFolder> {
	const root = handle as unknown as ReadableDirectoryHandle;
	let pointerFile: File | null = null;
	let ignoreFile: File | null = null;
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

			if (relPath === '.pntrignore') {
				ignoreFile = await entry.getFile();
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
	return finalizeLoadedFolder(root.name, pointerFile, ignoreFile, pdfs);
}

export async function loadFromDirectoryEntry(
	entry: FileSystemDirectoryEntry
): Promise<LoadedFolder> {
	const root = entry as unknown as ReadableFileSystemDirectoryEntry;
	let pointerFile: File | null = null;
	let ignoreFile: File | null = null;
	const pdfs: FolderPdf[] = [];

	async function walk(dir: ReadableFileSystemDirectoryEntry, prefix: string): Promise<void> {
		const children = await readAllDirectoryEntries(dir.createReader());
		for (const child of children) {
			const relPath = prefix === '' ? child.name : `${prefix}/${child.name}`;
			if (child.isDirectory) {
				if (child.name.startsWith('.')) continue;
				await walk(child, relPath);
				continue;
			}

			if (relPath === '.pntr') {
				pointerFile = await readEntryFile(child);
				continue;
			}

			if (relPath === '.pntrignore') {
				ignoreFile = await readEntryFile(child);
				continue;
			}

			if (isHiddenOrIgnored(relPath)) continue;

			if (child.name.toLowerCase().endsWith('.pdf')) {
				const file = await readEntryFile(child);
				pdfs.push({ path: normalizePosixPath(relPath), size: file.size, file });
			}
		}
	}

	await walk(root, '');
	return finalizeLoadedFolder(root.name, pointerFile, ignoreFile, pdfs);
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

const DEFAULT_DRIFT_CONCURRENCY = 6;

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new DOMException('Drift check aborted.', 'AbortError');
	}
}

export async function detectDrift(
	folder: LoadedFolder,
	payload: PointerPayload,
	options?: DetectDriftOptions
): Promise<DriftReport> {
	const signal = options?.signal;
	const concurrency = Math.max(1, options?.concurrency ?? DEFAULT_DRIFT_CONCURRENCY);
	throwIfAborted(signal);

	const rules = await readIgnoreRules(folder.ignoreFile);
	throwIfAborted(signal);

	const indexed = new Map<string, PointerFileEntry>();
	for (const entry of payload.files) {
		indexed.set(normalizePosixPath(entry.path), entry);
	}

	const seen = new Set<string>();
	const added: string[] = [];
	const modified: string[] = [];
	const toHash: Array<{ path: string; pdf: FolderPdf; entry: PointerFileEntry }> = [];

	for (const pdf of folder.pdfs) {
		const normalized = normalizePosixPath(pdf.path);
		if (isPathExcluded(normalized, rules, false)) continue;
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
		toHash.push({ path: normalized, pdf, entry });
	}

	if (toHash.length > 0) {
		let cursor = 0;
		const workerCount = Math.min(concurrency, toHash.length);
		const runWorker = async (): Promise<void> => {
			while (true) {
				throwIfAborted(signal);
				const idx = cursor++;
				if (idx >= toHash.length) return;
				const item = toHash[idx];
				const hash = await computeFastHash(item.pdf.file);
				throwIfAborted(signal);
				if (hash !== item.entry.fast_hash.toLowerCase()) {
					modified.push(item.path);
				}
			}
		};
		await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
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

export interface SubjectCount {
	name: string;
	count: number;
}

export function extractSubjectCounts(files: PointerFileEntry[]): SubjectCount[] {
	const counts = new Map<string, number>();
	for (const file of files) {
		const subject = getSubject(normalizePosixPath(file.path));
		counts.set(subject, (counts.get(subject) ?? 0) + 1);
	}
	return Array.from(counts.entries())
		.sort(([a], [b]) => comparePaths(a, b))
		.map(([name, count]) => ({ name, count }));
}

export function extractSubjects(files: PointerFileEntry[]): string[] {
	return extractSubjectCounts(files).map((entry) => entry.name);
}

export function shouldShowSubjectRail(subjects: readonly string[]): boolean {
	if (subjects.length === 0) return false;
	if (subjects.length === 1 && subjects[0] === '(root)') return false;
	return true;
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
