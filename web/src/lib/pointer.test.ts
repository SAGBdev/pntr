import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_ID, getModelSpec } from './models';
import { getSubject, parsePointer, type PointerHeader, type PointerPayload } from './pointer';
import { buildPointerBuffer, quantizeSymmetricInt8 } from './testing/pointer-builder';

function makeHeader(overrides?: Partial<PointerHeader>): PointerHeader {
	return {
		schema_version: 1,
		indexer_version: '0.1.0',
		generated_at: '2026-12-25T12:00:00Z',
		model: {
			provider: 'onnx-local',
			id: DEFAULT_MODEL_ID,
			dtype: 'q8',
			dims: 384,
			pooling: 'mean',
			normalize: true
		},
		stats: {
			file_count: 1,
			scanned_file_count: 0,
			page_count: 1,
			chunk_count: 1
		},
		quantization: {
			scheme: 'per-vector-symmetric-int8',
			scales_dtype: 'float32'
		},
		...overrides
	};
}

function makePayload(overrides?: Partial<PointerPayload>): PointerPayload {
	return {
		files: [
			{
				path: 'Fisica/unidad-2.pdf',
				size: 1234,
				fast_hash: 'deadbeef',
				page_count: 1,
				scanned_pages: [],
				status: 'ok'
			}
		],
		pages: [[0, 1, 'Unidad 2: Ley de Gauss y flujo eléctrico en el vacío.']],
		chunks: [[0, 0, 52]],
		...overrides
	};
}

function makeVector(dims: number, seed: number): Float32Array {
	const v = new Float32Array(dims);
	let normSq = 0;
	for (let i = 0; i < dims; i++) {
		const val = Math.sin(seed * 13.7 + i * 0.31);
		v[i] = val;
		normSq += val * val;
	}
	const norm = Math.sqrt(normSq);
	for (let i = 0; i < dims; i++) v[i] /= norm;
	return v;
}

describe('models registry', () => {
	it('resolves the default model spec and returns null for unknown ids', () => {
		const spec = getModelSpec(DEFAULT_MODEL_ID);
		expect(spec).not.toBeNull();
		expect(spec?.id).toBe('multilingual-e5-small');
		expect(spec?.dims).toBe(384);
		expect(getModelSpec('non-existent-model')).toBeNull();
	});
});

describe('getSubject', () => {
	it('extracts top-level folder name or (root)', () => {
		expect(getSubject('Fisica/unidad-2.pdf')).toBe('Fisica');
		expect(getSubject('Algebra/TPs/tp1.pdf')).toBe('Algebra');
		expect(getSubject('programa.pdf')).toBe('(root)');
	});
});

describe('parsePointer', () => {
	it('roundtrips a valid gzipped .pntr with zero-copy vector views', async () => {
		const dims = 384;
		const vec = makeVector(dims, 1);
		const { scale, q } = quantizeSymmetricInt8(vec);
		const scales = new Float32Array([scale]);

		const buffer = await buildPointerBuffer({
			header: makeHeader(),
			payload: makePayload(),
			scales,
			vectors: q
		});

		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('ok');
		if (parsed.status !== 'ok') return;

		expect(parsed.modelSupported).toBe(true);
		expect(parsed.modelSpec?.id).toBe(DEFAULT_MODEL_ID);
		expect(parsed.dims).toBe(dims);
		expect(parsed.payload.files[0].path).toBe('Fisica/unidad-2.pdf');

		// Zero-copy guarantee: typed array views reference the exact input ArrayBuffer.
		expect(parsed.scales.buffer).toBe(buffer);
		expect(parsed.vectors.buffer).toBe(buffer);
		expect(parsed.scales.byteOffset % 4).toBe(0);
		expect(parsed.scales[0]).toBeCloseTo(scale, 6);
		expect(parsed.vectors.length).toBe(dims);
		expect(Array.from(parsed.vectors)).toEqual(Array.from(q));
	});

	it('maintains 4-byte vector alignment across end mod 4 in {0, 1, 2, 3}', async () => {
		const dims = 384;
		const vec = makeVector(dims, 2);
		const { scale, q } = quantizeSymmetricInt8(vec);
		const seenMods = new Set<number>();

		for (let pad = 0; pad < 4; pad++) {
			const header = makeHeader({ indexer_version: `0.1.${'x'.repeat(pad)}` });

			const buffer = await buildPointerBuffer({
				header,
				payload: makePayload(),
				scales: new Float32Array([scale]),
				vectors: q,
				gzip: false
			});

			const view = new DataView(buffer);
			const end = 24 + view.getUint32(8, true) + view.getUint32(12, true);
			seenMods.add(end % 4);

			const parsed = await parsePointer(buffer);
			expect(parsed.status).toBe('ok');
			if (parsed.status !== 'ok') continue;

			expect(parsed.scales.byteOffset % 4).toBe(0);
			expect(parsed.scales.buffer).toBe(buffer);
			expect(parsed.vectors.buffer).toBe(buffer);
			expect(parsed.scales[0]).toBeCloseTo(scale, 6);
		}

		expect(seenMods).toEqual(new Set([0, 1, 2, 3]));
	});

	it('returns invalid for bad magic bytes', async () => {
		const buffer = await buildPointerBuffer({
			header: makeHeader(),
			payload: makePayload(),
			magic: 'NOPE',
			includeVectors: false
		});
		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('invalid');
	});

	it('returns schema_mismatch for unsupported container_version', async () => {
		const buffer = await buildPointerBuffer({
			header: makeHeader(),
			payload: makePayload(),
			containerVersion: 2,
			includeVectors: false
		});
		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('schema_mismatch');
		if (parsed.status !== 'schema_mismatch') return;
		expect(parsed.containerVersion).toBe(2);
	});

	it('returns schema_mismatch with header for unsupported schema_version', async () => {
		const buffer = await buildPointerBuffer({
			header: makeHeader({ schema_version: 99 }),
			payload: makePayload(),
			includeVectors: false
		});
		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('schema_mismatch');
		if (parsed.status !== 'schema_mismatch') return;
		expect(parsed.schemaVersion).toBe(99);
		expect(parsed.header?.schema_version).toBe(99);
	});

	it('returns ok with modelSupported=false for unsupported model id', async () => {
		const dims = 8;
		const { scale, q } = quantizeSymmetricInt8(makeVector(dims, 3));
		const header = makeHeader({
			model: {
				provider: 'onnx-local',
				id: 'future-model-v9',
				dtype: 'q8',
				dims,
				pooling: 'mean',
				normalize: true
			}
		});
		const buffer = await buildPointerBuffer({
			header,
			payload: makePayload(),
			scales: new Float32Array([scale]),
			vectors: q
		});
		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('ok');
		if (parsed.status !== 'ok') return;
		expect(parsed.modelSupported).toBe(false);
		expect(parsed.modelSpec).toBeNull();
		expect(parsed.dims).toBe(dims);
	});

	it('returns invalid for truncated buffers', async () => {
		expect((await parsePointer(new ArrayBuffer(12))).status).toBe('invalid');

		const full = await buildPointerBuffer({
			header: makeHeader(),
			payload: makePayload(),
			includeVectors: false
		});
		const truncated = full.slice(0, full.byteLength - 5);
		expect((await parsePointer(truncated)).status).toBe('invalid');
	});

	it('returns invalid when vectors length does not match chunk_count and dims', async () => {
		const buffer = await buildPointerBuffer({
			header: makeHeader(),
			payload: makePayload(),
			scales: new Float32Array([1]),
			vectors: new Int8Array(10),
			includeVectors: true
		});
		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('invalid');
	});

	it('accepts optional string error field on status=error entries', async () => {
		const payload = makePayload({
			files: [
				{
					path: 'locked.pdf',
					size: 123,
					fast_hash: 'abc',
					page_count: 0,
					scanned_pages: [],
					status: 'error',
					error: 'Password-protected PDF'
				}
			],
			pages: [],
			chunks: []
		});
		const buffer = await buildPointerBuffer({
			header: makeHeader({
				stats: { file_count: 1, scanned_file_count: 0, page_count: 0, chunk_count: 0 }
			}),
			payload,
			includeVectors: false
		});
		const parsed = await parsePointer(buffer);
		expect(parsed.status).toBe('ok');
		if (parsed.status !== 'ok') return;
		expect(parsed.payload.files[0].error).toBe('Password-protected PDF');
	});

	it('returns invalid for malformed files entries', async () => {
		const cases: unknown[] = [
			[{ path: '', size: 1, fast_hash: 'a', page_count: 1, scanned_pages: [], status: 'ok' }],
			[
				{
					path: 'a.pdf',
					size: -1,
					fast_hash: 'a',
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				}
			],
			[
				{
					path: 'a.pdf',
					size: 1,
					fast_hash: 'a',
					page_count: 1,
					scanned_pages: [],
					status: 'unknown'
				}
			],
			[
				{
					path: 'a.pdf',
					size: 1,
					fast_hash: 'a',
					page_count: 1,
					scanned_pages: [],
					status: 'error',
					error: 42
				}
			]
		];

		for (const files of cases) {
			const payload = { files, pages: [], chunks: [] } as unknown as PointerPayload;
			const buffer = await buildPointerBuffer({
				header: makeHeader({
					stats: { file_count: 1, scanned_file_count: 0, page_count: 0, chunk_count: 0 }
				}),
				payload,
				includeVectors: false
			});
			const parsed = await parsePointer(buffer);
			expect(parsed.status).toBe('invalid');
			if (parsed.status === 'invalid') {
				expect(parsed.reason.length).toBeGreaterThan(0);
			}
		}
	});

	it('returns invalid for malformed pages tuples and out-of-bounds fileIdx', async () => {
		const baseFiles = makePayload().files;
		const cases: unknown[] = [
			[[0, 1]],
			[[-1, 1, 'text']],
			[[1, 1, 'text']],
			[[0, 0, 'text']],
			[[0, 1, 123]]
		];

		for (const pages of cases) {
			const payload = { files: baseFiles, pages, chunks: [] } as unknown as PointerPayload;
			const buffer = await buildPointerBuffer({
				header: makeHeader({
					stats: { file_count: 1, scanned_file_count: 0, page_count: 1, chunk_count: 0 }
				}),
				payload,
				includeVectors: false
			});
			const parsed = await parsePointer(buffer);
			expect(parsed.status).toBe('invalid');
			if (parsed.status === 'invalid') {
				expect(parsed.reason.length).toBeGreaterThan(0);
			}
		}
	});

	it('returns invalid for malformed chunks tuples and out-of-bounds offsets', async () => {
		const base = makePayload();
		const textLen = base.pages[0][2].length;
		const cases: unknown[] = [
			[[0, 0]],
			[[-1, 0, 1]],
			[[1, 0, 1]],
			[[0, -1, 1]],
			[[0, 10, 5]],
			[[0, 0, textLen + 1]]
		];

		for (const chunks of cases) {
			const payload = { files: base.files, pages: base.pages, chunks } as unknown as PointerPayload;
			const buffer = await buildPointerBuffer({
				header: makeHeader({
					stats: { file_count: 1, scanned_file_count: 0, page_count: 1, chunk_count: 1 }
				}),
				payload,
				includeVectors: false
			});
			const parsed = await parsePointer(buffer);
			expect(parsed.status).toBe('invalid');
			if (parsed.status === 'invalid') {
				expect(parsed.reason.length).toBeGreaterThan(0);
			}
		}
	});
});
