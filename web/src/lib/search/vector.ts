import { getSubject, type ParsedPointerOk } from '../pointer';
import { buildChunkSnippet } from './snippet';
import {
	computePagePosition,
	getFileName,
	type SearchHit,
	type SearchOptions,
	type SearchResult
} from './types';

const DEFAULT_LIMIT = 50;

export interface VectorSearchOptions extends SearchOptions {
	minScore?: number;
	maxScoreDrop?: number;
}

export function searchVectors(
	index: ParsedPointerOk,
	queryVec: Float32Array,
	options?: VectorSearchOptions
): SearchResult {
	const { dims, scales, vectors, payload } = index;
	if (!dims || queryVec.length !== dims) {
		return {
			mode: 'hybrid',
			hits: [],
			totalMatches: 0,
			error: `Query vector length (${queryVec.length}) does not match index dimensions (${dims}).`
		};
	}

	const chunkCount = payload.chunks.length;
	if (chunkCount === 0 || scales.length === 0) {
		return { mode: 'hybrid', hits: [], totalMatches: 0, error: null };
	}

	const subjectFilter = options?.subject ?? null;
	const limit = options?.limit ?? DEFAULT_LIMIT;

	// Deduplicate to best-scoring chunk per (fileIdx, pageNum).
	const bestByPage = new Map<string, { chunkIdx: number; score: number }>();

	for (let c = 0; c < chunkCount; c++) {
		const chunk = payload.chunks[c];
		const page = payload.pages[chunk[0]];
		if (!page) continue;

		const file = payload.files[page[0]];
		if (!file) continue;

		if (subjectFilter !== null && getSubject(file.path) !== subjectFilter) continue;

		const baseOffset = c * dims;
		let dot = 0;
		for (let d = 0; d < dims; d++) {
			dot += queryVec[d] * vectors[baseOffset + d];
		}
		const score = scales[c] * dot;

		const pageKey = `${page[0]}:${page[1]}`;
		const prev = bestByPage.get(pageKey);
		if (!prev || score > prev.score) {
			bestByPage.set(pageKey, { chunkIdx: c, score });
		}
	}

	let ranked = Array.from(bestByPage.values()).sort((a, b) => b.score - a.score);

	const minScore = options?.minScore;
	const maxScoreDrop = options?.maxScoreDrop;
	if (ranked.length > 0 && (minScore !== undefined || maxScoreDrop !== undefined)) {
		const topScore = ranked[0].score;
		const dropFloor = maxScoreDrop !== undefined ? topScore - maxScoreDrop : -Infinity;
		const floor = Math.max(minScore ?? -Infinity, dropFloor);
		ranked = ranked.filter((item) => item.score >= floor);
	}

	const take = Math.min(limit, ranked.length);
	const hits: SearchHit[] = [];

	for (let i = 0; i < take; i++) {
		const { chunkIdx, score } = ranked[i];
		const [pageIdx, charStart, charEnd] = payload.chunks[chunkIdx];
		const [fileIdx, pageNum, text] = payload.pages[pageIdx];
		const file = payload.files[fileIdx];
		const { snippet } = buildChunkSnippet(text, charStart, charEnd);
		const { pagePosition, pageArea } = computePagePosition(text, charStart);

		hits.push({
			fileIdx,
			path: file.path,
			fileName: getFileName(file.path),
			subject: getSubject(file.path),
			pageNum,
			pagePosition,
			pageArea,
			snippet,
			highlights: [],
			score,
			semanticScore: score,
			sources: ['semantic']
		});
	}

	return {
		mode: 'hybrid',
		hits,
		totalMatches: ranked.length,
		error: null
	};
}
