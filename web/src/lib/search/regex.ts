import { getSubject, type PointerPayload } from '../pointer';
import { parseRegexQuery } from './router';
import { buildLineSnippet } from './snippet';
import {
	computePagePosition,
	getFileName,
	type MatchSpan,
	type SearchHit,
	type SearchOptions,
	type SearchResult
} from './types';

const DEFAULT_LIMIT = 50;
const MAX_STORED_SPANS_PER_PAGE = 500;

export function searchRegex(
	payload: PointerPayload,
	query: string,
	options?: SearchOptions
): SearchResult {
	const trimmed = query.trim();
	if (trimmed === '') {
		return { mode: 'regex', hits: [], totalMatches: 0, error: null };
	}

	const { pattern, flags } = parseRegexQuery(trimmed);
	const execFlags = flags.includes('g') ? flags : `${flags}g`;

	let regex: RegExp;
	try {
		regex = new RegExp(pattern, execFlags);
	} catch (err) {
		return {
			mode: 'regex',
			hits: [],
			totalMatches: 0,
			error: err instanceof Error ? err.message : String(err)
		};
	}

	const subjectFilter = options?.subject ?? null;
	const limit = options?.limit ?? DEFAULT_LIMIT;
	const unicodeMode = regex.unicode || regex.unicodeSets;

	const hits: SearchHit[] = [];
	let totalMatches = 0;

	for (let p = 0; p < payload.pages.length; p++) {
		const [fileIdx, pageNum, text] = payload.pages[p];
		const file = payload.files[fileIdx];
		if (!file) continue;

		const subject = getSubject(file.path);
		if (subjectFilter !== null && subject !== subjectFilter) continue;

		regex.lastIndex = 0;
		const ranges: MatchSpan[] = [];
		let pageMatchCount = 0;

		let match: RegExpExecArray | null;
		while ((match = regex.exec(text)) !== null) {
			const matchText = match[0];
			const start = match.index;
			const end = start + matchText.length;

			if (matchText.length === 0) {
				// Prevent infinite loop on zero-length matches (e.g. `^`, `$`, `a*`).
				const cp = unicodeMode ? text.codePointAt(regex.lastIndex) : undefined;
				regex.lastIndex += cp !== undefined && cp > 0xffff ? 2 : 1;
				if (regex.lastIndex > text.length) break;
				continue;
			}

			pageMatchCount++;
			if (ranges.length < MAX_STORED_SPANS_PER_PAGE) {
				ranges.push({ start, end });
			}
		}

		if (pageMatchCount === 0) continue;

		totalMatches += pageMatchCount;
		const { snippet, highlights } = buildLineSnippet(text, ranges);
		const { pagePosition, pageArea } = computePagePosition(text, ranges[0].start);

		hits.push({
			fileIdx,
			path: file.path,
			fileName: getFileName(file.path),
			subject,
			pageNum,
			pagePosition,
			pageArea,
			snippet,
			highlights,
			score: pageMatchCount,
			sources: ['regex']
		});
	}

	hits.sort((a, b) => b.score - a.score || a.fileIdx - b.fileIdx || a.pageNum - b.pageNum);

	return {
		mode: 'regex',
		hits: hits.slice(0, limit),
		totalMatches,
		error: null
	};
}
