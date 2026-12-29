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
const DEFAULT_TIME_BUDGET_MS = 250;
const EMPTY_DELIMITED_REGEX = /^\/\/[dgimsuvy]*$/;

export interface RegexSearchOptions extends SearchOptions {
	timeBudgetMs?: number;
	now?: () => number;
}

export function searchRegex(
	payload: PointerPayload,
	query: string,
	options?: RegexSearchOptions
): SearchResult {
	const trimmed = query.trim();
	if (trimmed === '') {
		return { mode: 'regex', hits: [], totalMatches: 0, error: null };
	}

	if (EMPTY_DELIMITED_REGEX.test(trimmed)) {
		return {
			mode: 'regex',
			hits: [],
			totalMatches: 0,
			error: 'Regex pattern cannot be empty.'
		};
	}

	const { pattern, flags } = parseRegexQuery(trimmed);
	if (pattern === '') {
		return {
			mode: 'regex',
			hits: [],
			totalMatches: 0,
			error: 'Regex pattern cannot be empty.'
		};
	}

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
	const budgetMs = options?.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
	const now = options?.now ?? (() => performance.now());
	const startedAt = now();
	const unicodeMode = regex.unicode || regex.unicodeSets;

	const hits: SearchHit[] = [];
	let totalMatches = 0;
	let timedOut = false;

	for (let p = 0; p < payload.pages.length; p++) {
		if (p > 0 && now() - startedAt > budgetMs) {
			timedOut = true;
			break;
		}

		const [fileIdx, pageNum, text] = payload.pages[p];
		const file = payload.files[fileIdx];
		if (!file) continue;

		const subject = getSubject(file.path);
		if (subjectFilter !== null && subject !== subjectFilter) continue;

		regex.lastIndex = 0;
		const ranges: MatchSpan[] = [];
		let pageMatchCount = 0;
		let iter = 0;

		let match: RegExpExecArray | null;
		while ((match = regex.exec(text)) !== null) {
			iter++;
			if ((iter & 63) === 0 && now() - startedAt > budgetMs) {
				timedOut = true;
				break;
			}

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

		if (pageMatchCount > 0) {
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

		if (timedOut) break;
	}

	hits.sort((a, b) => b.score - a.score || a.fileIdx - b.fileIdx || a.pageNum - b.pageNum);

	return {
		mode: 'regex',
		hits: hits.slice(0, limit),
		totalMatches,
		error: timedOut
			? `Regex search timed out after ${budgetMs} ms — showing partial results. Try a more specific pattern.`
			: null
	};
}
