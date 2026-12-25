export type SearchMode = 'auto' | 'hybrid' | 'lexical' | 'regex';

export type ResolvedSearchMode = 'hybrid' | 'lexical' | 'regex';

export type SearchSource = 'regex' | 'lexical' | 'semantic';

export interface MatchSpan {
	start: number;
	end: number;
}

export interface SearchHit {
	fileIdx: number;
	path: string;
	fileName: string;
	subject: string;
	pageNum: number;
	snippet: string;
	highlights: MatchSpan[];
	score: number;
	semanticScore?: number;
	sources: SearchSource[];
}

export interface SearchResult {
	mode: ResolvedSearchMode;
	hits: SearchHit[];
	totalMatches: number;
	error: string | null;
}

export interface SearchOptions {
	subject?: string | null;
	limit?: number;
}

export function getFileName(posixPath: string): string {
	const slashIdx = posixPath.lastIndexOf('/');
	return slashIdx === -1 ? posixPath : posixPath.slice(slashIdx + 1);
}
