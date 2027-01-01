import { describe, expect, it } from 'vitest';
import {
	buildPdfFragment,
	compileIgnorePatterns,
	computeFastHash,
	detectDrift,
	extractSubjectCounts,
	extractSubjects,
	isHiddenOrIgnored,
	isPathExcluded,
	loadFromDirectoryEntry,
	loadFromDirectoryHandle,
	loadFromFileList,
	normalizePosixPath,
	parseIgnoreText,
	shouldShowSubjectRail
} from './folder';
import type { PointerPayload } from './pointer';

function makeFile(name: string, content: string | Uint8Array, relPath?: string): File {
	const part: BlobPart =
		typeof content === 'string'
			? content
			: (content.buffer.slice(
					content.byteOffset,
					content.byteOffset + content.byteLength
				) as ArrayBuffer);
	const file = new File([part], name);
	if (relPath !== undefined) {
		Object.defineProperty(file, 'webkitRelativePath', {
			value: relPath,
			configurable: true
		});
	}
	return file;
}

describe('path helpers', () => {
	it('normalizes backslashes and leading slashes/dots', () => {
		expect(normalizePosixPath('.\\Fisica\\unidad-1.pdf')).toBe('Fisica/unidad-1.pdf');
		expect(normalizePosixPath('//./Algebra/tp1.pdf')).toBe('Algebra/tp1.pdf');
	});

	it('normalizes NFD accented paths to NFC', () => {
		const nfd = 'Física/Álgebra.pdf'.normalize('NFD');
		const nfc = 'Física/Álgebra.pdf'.normalize('NFC');
		expect(nfd).not.toBe(nfc);
		expect(normalizePosixPath(nfd)).toBe(nfc);
	});

	it('ignores hidden files, hidden dirs, and desktop.ini except root .pntr', () => {
		expect(isHiddenOrIgnored('.pntr')).toBe(false);
		expect(isHiddenOrIgnored('Fisica/.pntr')).toBe(true);
		expect(isHiddenOrIgnored('.git/config.pdf')).toBe(true);
		expect(isHiddenOrIgnored('Fisica/.hidden.pdf')).toBe(true);
		expect(isHiddenOrIgnored('Fisica/desktop.ini')).toBe(true);
		expect(isHiddenOrIgnored('Fisica/DESKTOP.INI')).toBe(true);
		expect(isHiddenOrIgnored('Fisica/unidad-1.pdf')).toBe(false);
	});
});

describe('loadFromFileList', () => {
	it('strips root prefix, keeps .pntr and sorted PDFs, and skips hidden/desktop.ini', () => {
		const files = [
			makeFile('b.pdf', 'pdf-b', 'Uni/Fisica/b.pdf'),
			makeFile('a.PDF', 'pdf-a', 'Uni/Algebra/a.PDF'),
			makeFile('.pntr', 'ptr', 'Uni/.pntr'),
			makeFile('desktop.ini', 'ini', 'Uni/Fisica/desktop.ini'),
			makeFile('.secret.pdf', 'sec', 'Uni/Fisica/.secret.pdf'),
			makeFile('ignored.pdf', 'hid', 'Uni/.git/ignored.pdf'),
			makeFile('notes.txt', 'txt', 'Uni/notes.txt'),
			makeFile('root.pdf', 'root', 'Uni/root.pdf')
		];

		const loaded = loadFromFileList(files);
		expect(loaded.name).toBe('Uni');
		expect(loaded.pointerFile?.name).toBe('.pntr');
		expect(loaded.pdfs.map((p) => p.path)).toEqual(['Algebra/a.PDF', 'Fisica/b.pdf', 'root.pdf']);
	});
});

describe('computeFastHash', () => {
	it('hashes entire file when size <= 128 KiB', async () => {
		const data = new Uint8Array(1024);
		data.fill(7);
		const fileA = makeFile('a.pdf', data);

		const modified = new Uint8Array(data);
		modified[512] = 8;
		const fileB = makeFile('b.pdf', modified);

		const hashA = await computeFastHash(fileA);
		const hashB = await computeFastHash(fileB);
		expect(hashA).toMatch(/^[0-9a-f]{64}$/);
		expect(hashA).not.toBe(hashB);
	});

	it('hashes only first 64 KiB + last 64 KiB when size > 128 KiB', async () => {
		const size = 200_000;
		const base = new Uint8Array(size);
		base.fill(1);
		base[10] = 42;
		base[size - 10] = 99;

		const middleChanged = new Uint8Array(base);
		middleChanged[100_000] = 123;

		const edgeChanged = new Uint8Array(base);
		edgeChanged[size - 1] = 200;

		const hashBase = await computeFastHash(makeFile('base.pdf', base));
		const hashMid = await computeFastHash(makeFile('mid.pdf', middleChanged));
		const hashEdge = await computeFastHash(makeFile('edge.pdf', edgeChanged));

		expect(hashBase).toBe(hashMid);
		expect(hashBase).not.toBe(hashEdge);
	});
});

describe('detectDrift & extractSubjects', () => {
	it('reports added, modified (size & hash), deleted, and ignores unchanged files', async () => {
		const sameFile = makeFile('same.pdf', 'unchanged-content', 'Uni/Fisica/same.pdf');
		const modSizeFile = makeFile('mod-size.pdf', 'longer-content!', 'Uni/Fisica/mod-size.pdf');
		const modHashFile = makeFile('mod-hash.pdf', 'bbbb', 'Uni/Algebra/mod-hash.pdf');
		const addedFile = makeFile('added.pdf', 'new-pdf', 'Uni/Quimica/added.pdf');

		const sameHash = await computeFastHash(sameFile);
		const oldHash = await computeFastHash(makeFile('old.pdf', 'aaaa'));

		const payload: PointerPayload = {
			files: [
				{
					path: 'Fisica/same.pdf',
					size: sameFile.size,
					fast_hash: sameHash,
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: 'Fisica/mod-size.pdf',
					size: 3,
					fast_hash: '00',
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: 'Algebra/mod-hash.pdf',
					size: modHashFile.size,
					fast_hash: oldHash,
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: 'Historia/deleted.pdf',
					size: 50,
					fast_hash: 'ff',
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				}
			],
			pages: [],
			chunks: []
		};

		const folder = loadFromFileList([sameFile, modSizeFile, modHashFile, addedFile]);
		const drift = await detectDrift(folder, payload);

		expect(drift).toEqual({
			added: ['Quimica/added.pdf'],
			modified: ['Algebra/mod-hash.pdf', 'Fisica/mod-size.pdf'],
			deleted: ['Historia/deleted.pdf']
		});

		expect(extractSubjects(payload.files)).toEqual(['Algebra', 'Fisica', 'Historia']);
		expect(extractSubjectCounts(payload.files)).toEqual([
			{ name: 'Algebra', count: 1 },
			{ name: 'Fisica', count: 2 },
			{ name: 'Historia', count: 1 }
		]);
	});

	it('counts root-level PDFs and auto-hides the subject rail for flat folders', () => {
		const rootFiles: PointerPayload['files'] = [
			{
				path: 'intro.pdf',
				size: 10,
				fast_hash: 'aa',
				page_count: 1,
				scanned_pages: [],
				status: 'ok'
			},
			{
				path: 'notes.pdf',
				size: 20,
				fast_hash: 'bb',
				page_count: 2,
				scanned_pages: [],
				status: 'ok'
			}
		];
		expect(extractSubjectCounts(rootFiles)).toEqual([{ name: '(root)', count: 2 }]);
		expect(shouldShowSubjectRail(extractSubjects(rootFiles))).toBe(false);
		expect(shouldShowSubjectRail([])).toBe(false);
		expect(shouldShowSubjectRail(['(root)', 'Fisica'])).toBe(true);
		expect(shouldShowSubjectRail(['Fisica'])).toBe(true);
	});

	it('reports zero drift between NFD folder files and NFC pointer entries', async () => {
		const nfcPath = 'Física/Álgebra.pdf'.normalize('NFC');
		const nfdPath = 'Física/Álgebra.pdf'.normalize('NFD');
		const file = makeFile('Álgebra.pdf'.normalize('NFD'), 'same-content', `Uni/${nfdPath}`);
		const hash = await computeFastHash(file);

		const payload: PointerPayload = {
			files: [
				{
					path: nfcPath,
					size: file.size,
					fast_hash: hash,
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				}
			],
			pages: [],
			chunks: []
		};

		const folder = loadFromFileList([file]);
		const drift = await detectDrift(folder, payload);
		expect(drift).toEqual({ added: [], modified: [], deleted: [] });
	});
});

describe('buildPdfFragment', () => {
	it('uses FitH for top-of-page hits and FitH,<top> for middle/bottom hits', () => {
		expect(buildPdfFragment(4)).toBe('#page=4&view=FitH');
		expect(buildPdfFragment(4, { pagePosition: 0.1 })).toBe('#page=4&view=FitH');
		expect(buildPdfFragment(4, { pagePosition: 0.5 })).toBe('#page=4&view=FitH,270');
		expect(buildPdfFragment(4, { pagePosition: 0.9 })).toBe('#page=4&view=FitH,550');
	});
});

describe('.pntrignore support', () => {
	it('matches shared minimal glob subset identically to Python indexer', () => {
		const ignoreText = [
			'# Comment',
			'',
			'archive/',
			'*.draft.pdf',
			'old/**',
			'/root-only.pdf',
			'**/backup/*.pdf',
			'Exclúido/'.normalize('NFD')
		].join('\n');

		const patterns = parseIgnoreText(ignoreText);
		expect(patterns).toHaveLength(6);
		const rules = compileIgnorePatterns(patterns);

		expect(isPathExcluded('archive', rules, true)).toBe(true);
		expect(isPathExcluded('archive/a.pdf', rules, false)).toBe(true);
		expect(isPathExcluded('nested/archive/b.pdf', rules, false)).toBe(true);
		expect(isPathExcluded('archive.pdf', rules, false)).toBe(false);
		expect(isPathExcluded('sub/note.draft.pdf', rules, false)).toBe(true);
		expect(isPathExcluded('old/deep/a.pdf', rules, false)).toBe(true);
		expect(isPathExcluded('root-only.pdf', rules, false)).toBe(true);
		expect(isPathExcluded('sub/root-only.pdf', rules, false)).toBe(false);
		expect(isPathExcluded('a/backup/b.pdf', rules, false)).toBe(true);
		expect(isPathExcluded('Exclúido/item.pdf'.normalize('NFC'), rules, false)).toBe(true);
	});

	it('ignores .pntrignore-matched files in detectDrift via FileList', async () => {
		const keep = makeFile('keep.pdf', 'keep', 'Uni/keep.pdf');
		const draft = makeFile('a.draft.pdf', 'draft', 'Uni/sub/a.draft.pdf');
		const archived = makeFile('old.pdf', 'old', 'Uni/archive/old.pdf');
		const ignore = makeFile('.pntrignore', '# skip\narchive/\n*.draft.pdf\n', 'Uni/.pntrignore');
		const keepHash = await computeFastHash(keep);

		const payload: PointerPayload = {
			files: [
				{
					path: 'keep.pdf',
					size: keep.size,
					fast_hash: keepHash,
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				}
			],
			pages: [],
			chunks: []
		};

		const folder = loadFromFileList([keep, draft, archived, ignore]);
		expect(folder.ignoreFile?.name).toBe('.pntrignore');
		expect(await detectDrift(folder, payload)).toEqual({
			added: [],
			modified: [],
			deleted: []
		});
	});

	it('filters .pntrignore-matched files in loadFromDirectoryHandle', async () => {
		const keep = makeFile('keep.pdf', 'keep');
		const skipped = makeFile('skip.pdf', 'skip');
		const ignore = makeFile('.pntrignore', 'archive/\n');

		const fileEntry = (name: string, file: File) => ({
			kind: 'file' as const,
			name,
			getFile: () => Promise.resolve(file)
		});
		const mockHandle = {
			kind: 'directory',
			name: 'Uni',
			async *entries() {
				await Promise.resolve();
				yield ['keep.pdf', fileEntry('keep.pdf', keep)];
				yield ['.pntrignore', fileEntry('.pntrignore', ignore)];
				yield [
					'archive',
					{
						kind: 'directory',
						name: 'archive',
						async *entries() {
							await Promise.resolve();
							yield ['skip.pdf', fileEntry('skip.pdf', skipped)];
						}
					}
				];
			}
		} as unknown as FileSystemDirectoryHandle;

		const loaded = await loadFromDirectoryHandle(mockHandle);
		expect(loaded.pdfs.map((p) => p.path)).toEqual(['keep.pdf']);
		expect(loaded.ignoreFile?.name).toBe('.pntrignore');
	});
});

describe('loadFromDirectoryEntry', () => {
	it('reads all directory batches, filters hidden/.pntrignore files, and sorts PDFs', async () => {
		const fileEntry = (name: string, file: File) => ({
			isFile: true as const,
			isDirectory: false as const,
			name,
			file: (ok: (f: File) => void) => ok(file)
		});
		const dirEntry = (name: string, batches: unknown[][]) => ({
			isFile: false as const,
			isDirectory: true as const,
			name,
			createReader: () => {
				let idx = 0;
				return {
					readEntries: (ok: (entries: unknown[]) => void) => {
						ok(idx < batches.length ? batches[idx++] : []);
					}
				};
			}
		});

		const pointerFile = makeFile('.pntr', 'ptr');
		const ignoreFile = makeFile('.pntrignore', 'archive/\n*.draft.pdf\n');
		const bPdf = makeFile('b.pdf', 'pdf-b');
		const aPdf = makeFile('a.PDF', 'pdf-a');
		const draftPdf = makeFile('x.draft.pdf', 'draft');
		const archivedPdf = makeFile('old.pdf', 'old');
		const hiddenPdf = makeFile('.secret.pdf', 'sec');
		const desktopIni = makeFile('desktop.ini', 'ini');
		const rootPdf = makeFile('root.pdf', 'root');

		const rootEntry = dirEntry('Uni', [
			[
				fileEntry('.pntr', pointerFile),
				fileEntry('.pntrignore', ignoreFile),
				fileEntry('b.pdf', bPdf),
				fileEntry('.secret.pdf', hiddenPdf),
				fileEntry('desktop.ini', desktopIni)
			],
			[
				fileEntry('root.pdf', rootPdf),
				fileEntry('x.draft.pdf', draftPdf),
				dirEntry('.git', [[fileEntry('ignored.pdf', makeFile('ignored.pdf', 'git'))]]),
				dirEntry('archive', [[fileEntry('old.pdf', archivedPdf)]]),
				dirEntry('Fisica', [[fileEntry('a.PDF', aPdf)]])
			]
		]) as unknown as FileSystemDirectoryEntry;

		const loaded = await loadFromDirectoryEntry(rootEntry);
		expect(loaded.name).toBe('Uni');
		expect(loaded.pointerFile).toBe(pointerFile);
		expect(loaded.ignoreFile).toBe(ignoreFile);
		expect(loaded.pdfs.map((p) => p.path)).toEqual(['Fisica/a.PDF', 'b.pdf', 'root.pdf']);
	});
});

describe('detectDrift concurrency and AbortSignal', () => {
	it('rejects immediately with AbortError when signal is already aborted', async () => {
		const file = makeFile('a.pdf', 'same', 'Uni/a.pdf');
		const hash = await computeFastHash(file);
		const payload: PointerPayload = {
			files: [
				{
					path: 'a.pdf',
					size: file.size,
					fast_hash: hash,
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				}
			],
			pages: [],
			chunks: []
		};
		const controller = new AbortController();
		controller.abort();

		await expect(
			detectDrift(loadFromFileList([file]), payload, { signal: controller.signal })
		).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('hashes concurrently with bounded limit and cancels mid-flight on abort', async () => {
		const files = Array.from({ length: 6 }, (_, i) =>
			makeFile(`f${i}.pdf`, `content-${i}`, `Uni/f${i}.pdf`)
		);
		const hashes = await Promise.all(files.map((f) => computeFastHash(f)));
		const payload: PointerPayload = {
			files: files.map((f, i) => ({
				path: `f${i}.pdf`,
				size: f.size,
				fast_hash: i % 2 === 0 ? hashes[i] : '00'.repeat(32),
				page_count: 1,
				scanned_pages: [],
				status: 'ok'
			})),
			pages: [],
			chunks: []
		};

		const report = await detectDrift(loadFromFileList(files), payload, { concurrency: 2 });
		expect(report).toEqual({
			added: [],
			modified: ['f1.pdf', 'f3.pdf', 'f5.pdf'],
			deleted: []
		});

		const controller = new AbortController();
		const slowFiles = files.map((f, i) => {
			const original = f.arrayBuffer.bind(f);
			Object.defineProperty(f, 'arrayBuffer', {
				value: async () => {
					if (i === 0) controller.abort();
					return original();
				},
				configurable: true
			});
			return f;
		});

		await expect(
			detectDrift(loadFromFileList(slowFiles), payload, {
				concurrency: 2,
				signal: controller.signal
			})
		).rejects.toMatchObject({ name: 'AbortError' });
	});
});
