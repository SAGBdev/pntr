import type { SearchHit, SearchResult, SearchSource } from './types';

const DEFAULT_RRF_K = 60;
const DEFAULT_LIMIT = 50;

export interface HybridMergeOptions {
	k?: number;
	limit?: number;
	lexicalWeight?: number;
	semanticWeight?: number;
}

export function mergeHybridRrf(
	lexical: SearchResult,
	semantic: SearchResult,
	options?: HybridMergeOptions
): SearchResult {
	const k = options?.k ?? DEFAULT_RRF_K;
	const limit = options?.limit ?? DEFAULT_LIMIT;
	const lexicalWeight = options?.lexicalWeight ?? 1;
	const semanticWeight = options?.semanticWeight ?? 1;

	const merged = new Map<string, { hit: SearchHit; score: number; sources: Set<SearchSource> }>();

	function accumulate(result: SearchResult, weight: number, preferSnippet: boolean): void {
		for (let i = 0; i < result.hits.length; i++) {
			const candidate = result.hits[i];
			const rrfContribution = weight / (k + i + 1);
			const key = `${candidate.fileIdx}:${candidate.pageNum}`;
			const existing = merged.get(key);

			if (!existing) {
				merged.set(key, {
					hit: { ...candidate },
					score: rrfContribution,
					sources: new Set(candidate.sources)
				});
				continue;
			}

			existing.score += rrfContribution;
			for (const src of candidate.sources) {
				existing.sources.add(src);
			}

			const existingHasHighlights = existing.hit.highlights.length > 0;
			const candidateHasHighlights = candidate.highlights.length > 0;
			const preservedSemanticScore = existing.hit.semanticScore ?? candidate.semanticScore;

			if (
				(candidateHasHighlights && !existingHasHighlights) ||
				(preferSnippet && candidateHasHighlights === existingHasHighlights)
			) {
				existing.hit = { ...candidate, semanticScore: preservedSemanticScore };
			} else if (preservedSemanticScore !== undefined) {
				existing.hit.semanticScore = preservedSemanticScore;
			}
		}
	}

	// Lexical hits added first so their highlighted snippet is preferred when tied.
	accumulate(lexical, lexicalWeight, true);
	accumulate(semantic, semanticWeight, false);

	const hits: SearchHit[] = Array.from(merged.values())
		.sort(
			(a, b) => b.score - a.score || a.hit.fileIdx - b.hit.fileIdx || a.hit.pageNum - b.hit.pageNum
		)
		.map(({ hit, score, sources }) => ({
			...hit,
			score,
			sources: Array.from(sources)
		}));

	return {
		mode: 'hybrid',
		hits: hits.slice(0, limit),
		totalMatches: hits.length,
		error: lexical.error ?? semantic.error
	};
}
