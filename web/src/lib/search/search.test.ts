import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL_ID } from '../models';
import type { ParsedPointerOk, PointerPayload } from '../pointer';
import { quantizeSymmetricInt8 } from '../testing/pointer-builder';
import { Bm25Index, foldText } from './bm25';
import { mergeHybridRrf } from './hybrid';
import { searchRegex } from './regex';
import { detectSearchMode, parseRegexQuery } from './router';
import { buildChunkSnippet, splitHighlights } from './snippet';
import { computePagePosition } from './types';
import { searchVectors } from './vector';

const samplePayload: PointerPayload = {
	files: [
		{
			path: 'Fisica/unidad-2.pdf',
			size: 1000,
			fast_hash: 'aa',
			page_count: 2,
			scanned_pages: [],
			status: 'ok'
		},
		{
			path: 'Algoritmos/tp12.pdf',
			size: 2000,
			fast_hash: 'bb',
			page_count: 1,
			scanned_pages: [],
			status: 'ok'
		}
	],
	pages: [
		[
			0,
			1,
			'Unidad 2: Física y Ley de Gauss\nEl flujo eléctrico depende de la carga encerrada.\nLa fórmula E=mc2 aparece como referencia histórica.'
		],
		[
			0,
			2,
			'Ejercicios de física aplicada: TP 12\nCalcular la energía cinética en 42 joules para el problema 3.'
		],
		[1, 1, 'Trabajo práctico TP12 en C++\nLa complejidad temporal es O(n) usando una tabla hash.']
	],
	chunks: [
		[0, 0, 80],
		[1, 0, 60],
		[2, 0, 75]
	]
};

describe('detectSearchMode & parseRegexQuery', () => {
	it('routes regex queries by delimiter or metacharacters', () => {
		expect(detectSearchMode('/gauss/i', true)).toBe('regex');
		expect(detectSearchMode('/\\d+/', false)).toBe('regex');
		expect(detectSearchMode('TP\\s*\\d+', true)).toBe('regex');
		expect(detectSearchMode('foo.*bar', true)).toBe('regex');
		expect(detectSearchMode('[A-Z]{2}', true)).toBe('regex');
		expect(detectSearchMode('(gauss|faraday)', true)).toBe('regex');
		expect(detectSearchMode('^Unidad', true)).toBe('regex');
		expect(detectSearchMode('hash.$', true)).toBe('regex');
	});

	it('routes quoted phrases and 1-2 word queries to lexical', () => {
		expect(detectSearchMode('"ley de gauss"', true)).toBe('lexical');
		expect(detectSearchMode('gauss', true)).toBe('lexical');
		expect(detectSearchMode('c++ complexity', true)).toBe('lexical');
	});

	it('routes 3+ word queries to hybrid and degrades to lexical without semantic', () => {
		expect(detectSearchMode('flujo electrico carga encerrada', true)).toBe('hybrid');
		expect(detectSearchMode('flujo electrico carga encerrada', false)).toBe('lexical');
	});

	it('parses /pattern/flags and bare patterns with default i flag', () => {
		expect(parseRegexQuery('/gauss/m')).toEqual({ pattern: 'gauss', flags: 'm' });
		expect(parseRegexQuery('/gauss/')).toEqual({ pattern: 'gauss', flags: 'i' });
		expect(parseRegexQuery('TP\\d+')).toEqual({ pattern: 'TP\\d+', flags: 'i' });
	});
});

describe('searchRegex', () => {
	it('matches across pages with highlight spans and subject filter', () => {
		const res = searchRegex(samplePayload, '\\d+\\s+joules');
		expect(res.error).toBeNull();
		expect(res.totalMatches).toBe(1);
		expect(res.hits[0].pageNum).toBe(2);
		expect(splitHighlights(res.hits[0].snippet, res.hits[0].highlights)).toEqual([
			{ text: 'Calcular la energía cinética en ', mark: false },
			{ text: '42 joules', mark: true },
			{ text: ' para el problema 3.', mark: false }
		]);

		const filtered = searchRegex(samplePayload, 'TP', { subject: 'Algoritmos' });
		expect(filtered.hits).toHaveLength(1);
		expect(filtered.hits[0].fileName).toBe('tp12.pdf');
	});

	it('returns clean error on invalid regex syntax', () => {
		const res = searchRegex(samplePayload, '/[unclosed/');
		expect(res.hits).toHaveLength(0);
		expect(res.error).not.toBeNull();
	});

	it('terminates safely on zero-length matches', () => {
		const res = searchRegex(samplePayload, '^');
		expect(res.error).toBeNull();
		expect(res.totalMatches).toBe(0);
	});

	it('rejects empty delimited regex patterns cleanly', () => {
		for (const q of ['//', '//i']) {
			const res = searchRegex(samplePayload, q);
			expect(res.hits).toHaveLength(0);
			expect(res.error).toBe('Regex pattern cannot be empty.');
		}
	});

	it('aborts with partial results and a warning when time budget is exceeded', () => {
		const full = searchRegex(samplePayload, 'a');
		expect(full.hits.length).toBeGreaterThan(1);

		let calls = 0;
		const fakeNow = () => {
			calls++;
			// First call (startedAt) = 0; after first page completes = 300ms > 250ms budget
			return calls <= 1 ? 0 : 300;
		};

		const partial = searchRegex(samplePayload, 'a', { timeBudgetMs: 250, now: fakeNow });
		expect(partial.hits.length).toBeGreaterThanOrEqual(1);
		expect(partial.hits.length).toBeLessThan(full.hits.length);
		expect(partial.error).toContain('timed out');
	});
});

describe('Bm25Index', () => {
	const index = new Bm25Index(samplePayload);

	it('folds Spanish diacritics and preserves exact accented highlights', () => {
		expect(foldText('Física Eléctrica')).toBe('fisica electrica');

		const res = index.search('fisica');
		expect(res.hits.length).toBe(2);

		const segments = splitHighlights(res.hits[0].snippet, res.hits[0].highlights);
		const marked = segments.filter((s) => s.mark).map((s) => s.text.toLowerCase());
		expect(marked).toEqual(['física']);
	});

	it('preserves technical tokens like c++, o(n), tp12, and e=mc2', () => {
		expect(index.search('c++').hits[0]?.fileName).toBe('tp12.pdf');
		expect(index.search('o(n)').hits[0]?.fileName).toBe('tp12.pdf');
		expect(index.search('tp12').hits[0]?.fileName).toBe('tp12.pdf');
		expect(index.search('e=mc2').hits[0]?.fileName).toBe('unidad-2.pdf');
	});

	it('filters by exact quoted phrases case- and diacritic-insensitively', () => {
		const match = index.search('"flujo electrico"');
		expect(match.hits).toHaveLength(1);
		expect(match.hits[0].pageNum).toBe(1);

		const miss = index.search('"carga electrica"');
		expect(miss.hits).toHaveLength(0);
	});

	it('matches token prefixes of 3+ chars and ranks exact matches above prefix matches', () => {
		const prefixRes = index.search('compl');
		expect(prefixRes.hits).toHaveLength(1);
		expect(prefixRes.hits[0].fileName).toBe('tp12.pdf');

		const marked = splitHighlights(prefixRes.hits[0].snippet, prefixRes.hits[0].highlights)
			.filter((s) => s.mark)
			.map((s) => s.text.toLowerCase());
		expect(marked).toEqual(['complejidad']);
	});

	it('filters ES/EN stopwords in unquoted queries while preserving phrases and stopword-only fallback', () => {
		// "de" appears on pages 0 and 1, "hash" only on page 2 -> dropping "de" returns only page 2.
		const filtered = index.search('la tabla de hash');
		expect(filtered.hits).toHaveLength(1);
		expect(filtered.hits[0].fileName).toBe('tp12.pdf');

		// Quoted phrases still enforce stopwords verbatim.
		const quoted = index.search('"ley de gauss"');
		expect(quoted.hits).toHaveLength(1);
		expect(quoted.hits[0].pageNum).toBe(1);

		// Query containing only stopwords falls back to searching them rather than returning empty.
		const onlyStopwords = index.search('de');
		expect(onlyStopwords.hits.length).toBeGreaterThan(0);
	});
});

describe('buildChunkSnippet', () => {
	it('skips leading page numbers and single-char labels in chunk previews', () => {
		const text = '11\na\nTEOREMA DEL COSENO\nEn todo triángulo el cuadrado de un lado...';
		const res = buildChunkSnippet(text, 0, text.length, 220);
		expect(res.snippet).toBe('TEOREMA DEL COSENO En todo triángulo el cuadrado de un lado...');
		expect(res.highlights).toEqual([]);
	});
});

describe('computePagePosition', () => {
	it('classifies offsets into top, middle, and bottom page areas', () => {
		const text = 'x'.repeat(100);
		expect(computePagePosition(text, 10)).toEqual({ pagePosition: 0.1, pageArea: 'top' });
		expect(computePagePosition(text, 50)).toEqual({ pagePosition: 0.5, pageArea: 'middle' });
		expect(computePagePosition(text, 85)).toEqual({ pagePosition: 0.85, pageArea: 'bottom' });
	});
});

describe('searchVectors & mergeHybridRrf', () => {
	function makeVectorIndex(): ParsedPointerOk {
		const dims = 4;
		const chunkVecs = [
			new Float32Array([1, 0, 0, 0]),
			new Float32Array([0.8, 0.6, 0, 0]),
			new Float32Array([0, 0, 1, 0])
		];
		const scales = new Float32Array(3);
		const vectors = new Int8Array(3 * dims);
		for (let i = 0; i < 3; i++) {
			const { scale, q } = quantizeSymmetricInt8(chunkVecs[i]);
			scales[i] = scale;
			vectors.set(q, i * dims);
		}
		return {
			status: 'ok',
			header: {
				schema_version: 1,
				indexer_version: '0.1.0',
				generated_at: '2026-12-25T00:00:00Z',
				model: {
					provider: 'onnx-local',
					id: DEFAULT_MODEL_ID,
					dtype: 'q8',
					dims,
					pooling: 'mean',
					normalize: true
				},
				stats: {
					file_count: 2,
					scanned_file_count: 0,
					page_count: 3,
					chunk_count: 3
				},
				quantization: {
					scheme: 'per-vector-symmetric-int8',
					scales_dtype: 'float32'
				}
			},
			payload: samplePayload,
			scales,
			vectors,
			modelSupported: true,
			modelSpec: null,
			dims
		};
	}

	it('scores int8 quantized vectors, filters by subject, and deduplicates per page', () => {
		const base = makeVectorIndex();
		// Duplicate a second chunk on page 0 with a higher score to verify per-page dedup.
		const extraVec = quantizeSymmetricInt8(new Float32Array([0.9, 0.4, 0, 0]));
		const payload: PointerPayload = {
			...base.payload,
			chunks: [...base.payload.chunks, [0, 32, 80]]
		};
		const scales = new Float32Array([...base.scales, extraVec.scale]);
		const vectors = new Int8Array(4 * 4);
		vectors.set(base.vectors, 0);
		vectors.set(extraVec.q, 12);

		const idx: ParsedPointerOk = { ...base, payload, scales, vectors };
		const res = searchVectors(idx, new Float32Array([1, 0, 0, 0]));
		expect(res.error).toBeNull();
		expect(res.hits).toHaveLength(3); // 4 chunks deduped to 3 pages
		expect(res.hits[0].fileIdx).toBe(0);
		expect(res.hits[0].pageNum).toBe(1);
		expect(res.hits[0].score).toBeCloseTo(1, 2);

		const filtered = searchVectors(idx, new Float32Array([0, 0, 1, 0]), {
			subject: 'Algoritmos'
		});
		expect(filtered.hits).toHaveLength(1);
		expect(filtered.hits[0].fileName).toBe('tp12.pdf');
	});

	it('merges lexical and semantic results with RRF and prefers highlighted snippets', () => {
		const bm25 = new Bm25Index(samplePayload);
		const lexical = bm25.search('fisica');
		const semantic = searchVectors(makeVectorIndex(), new Float32Array([0.9, 0.1, 0, 0]));

		const merged = mergeHybridRrf(lexical, semantic, { k: 60 });
		expect(merged.mode).toBe('hybrid');
		expect(merged.hits[0].fileIdx).toBe(0);
		expect(merged.hits[0].pageNum).toBe(1);
		expect(merged.hits[0].sources).toEqual(['lexical', 'semantic']);
		expect(merged.hits[0].highlights.length).toBeGreaterThan(0);
		expect(merged.hits[0].semanticScore).toBeCloseTo(0.9, 1);

		const lexRank = lexical.hits.findIndex((h) => h.fileIdx === 0 && h.pageNum === 1) + 1;
		const semRank = semantic.hits.findIndex((h) => h.fileIdx === 0 && h.pageNum === 1) + 1;
		expect(lexRank).toBe(2);
		expect(semRank).toBe(1);
		expect(merged.hits[0].score).toBeCloseTo(1 / (60 + lexRank) + 1 / (60 + semRank), 6);
	});

	it('filters weak vector hits via minScore and maxScoreDrop', () => {
		const idx = makeVectorIndex();
		// Scores against [1,0,0,0] are ~1.0, ~0.8, ~0.0.
		const byMin = searchVectors(idx, new Float32Array([1, 0, 0, 0]), { minScore: 0.5 });
		expect(byMin.hits).toHaveLength(2);
		expect(byMin.totalMatches).toBe(2);

		const byDrop = searchVectors(idx, new Float32Array([1, 0, 0, 0]), {
			minScore: 0.5,
			maxScoreDrop: 0.1
		});
		expect(byDrop.hits).toHaveLength(1);
		expect(byDrop.hits[0].pageNum).toBe(1);

		const none = searchVectors(idx, new Float32Array([0, 0, 0, 1]), { minScore: 0.5 });
		expect(none.hits).toHaveLength(0);
		expect(none.totalMatches).toBe(0);
	});

	it('weights lexical above semantic in weighted RRF so exact #1 lexical beats semantic-only #1', () => {
		const bm25 = new Bm25Index(samplePayload);
		// Lexical matches only page 2 (Algoritmos/tp12.pdf)
		const lexical = bm25.search('hash');
		// Semantic strongly matches page 0 (Fisica/unidad-2.pdf) only
		const semantic = searchVectors(makeVectorIndex(), new Float32Array([1, 0, 0, 0]), {
			minScore: 0.9
		});

		const merged = mergeHybridRrf(lexical, semantic, {
			k: 60,
			lexicalWeight: 1.4,
			semanticWeight: 1
		});
		expect(merged.hits).toHaveLength(2);
		expect(merged.hits[0].fileName).toBe('tp12.pdf');
		expect(merged.hits[0].sources).toEqual(['lexical']);
		expect(merged.hits[1].fileName).toBe('unidad-2.pdf');
		expect(merged.hits[1].sources).toEqual(['semantic']);
	});
});
