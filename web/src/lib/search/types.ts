export type SearchMode = 'auto' | 'hybrid' | 'lexical' | 'regex';

export type ResolvedSearchMode = 'hybrid' | 'lexical' | 'regex';

export type SearchSource = 'regex' | 'lexical' | 'semantic';

export type PageArea = 'top' | 'middle' | 'bottom';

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
	pagePosition?: number;
	pageArea?: PageArea;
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

export function computePagePosition(
	text: string,
	offset: number
): { pagePosition: number; pageArea: PageArea } {
	if (text.length === 0) {
		return { pagePosition: 0, pageArea: 'top' };
	}
	const clamped = Math.max(0, Math.min(text.length, offset));
	const pagePosition = clamped / text.length;
	const pageArea: PageArea =
		pagePosition < 0.33 ? 'top' : pagePosition < 0.67 ? 'middle' : 'bottom';
	return { pagePosition, pageArea };
}
