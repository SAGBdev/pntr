import type { MatchSpan } from './types';

export interface SnippetResult {
	snippet: string;
	highlights: MatchSpan[];
}

export interface HighlightSegment {
	text: string;
	mark: boolean;
}

function normalizeSpans(ranges: MatchSpan[], maxLen: number): MatchSpan[] {
	const valid: MatchSpan[] = [];
	for (const range of ranges) {
		const start = Math.max(0, Math.min(maxLen, range.start));
		const end = Math.max(0, Math.min(maxLen, range.end));
		if (end > start) {
			valid.push({ start, end });
		}
	}
	if (valid.length <= 1) return valid;

	valid.sort((a, b) => a.start - b.start || a.end - b.end);
	const merged: MatchSpan[] = [valid[0]];
	for (let i = 1; i < valid.length; i++) {
		const current = valid[i];
		const prev = merged[merged.length - 1];
		if (current.start <= prev.end) {
			if (current.end > prev.end) {
				prev.end = current.end;
			}
		} else {
			merged.push(current);
		}
	}
	return merged;
}

function findLineBounds(text: string, pos: number): { start: number; end: number } {
	let start = text.lastIndexOf('\n', Math.max(0, pos - 1));
	start = start === -1 ? 0 : start + 1;

	let end = text.indexOf('\n', pos);
	end = end === -1 ? text.length : end;

	if (end > start && text.charCodeAt(end - 1) === 13) {
		end--;
	}
	return { start, end };
}

function trimHorizontalBounds(
	text: string,
	start: number,
	end: number
): { start: number; end: number } {
	let s = start;
	let e = end;
	while (s < e && (text[s] === ' ' || text[s] === '\t')) s++;
	while (e > s && (text[e - 1] === ' ' || text[e - 1] === '\t')) e--;
	return { start: s, end: e };
}

export function buildLineSnippet(
	text: string,
	matchRanges: MatchSpan[],
	maxChars = 180
): SnippetResult {
	if (text.length === 0) {
		return { snippet: '', highlights: [] };
	}

	const merged = normalizeSpans(matchRanges, text.length);
	if (merged.length === 0) {
		const line = trimHorizontalBounds(text, 0, findLineBounds(text, 0).end);
		const clippedEnd = Math.min(line.end, line.start + maxChars);
		const suffix = clippedEnd < line.end ? '…' : '';
		return {
			snippet: `${text.slice(line.start, clippedEnd)}${suffix}`,
			highlights: []
		};
	}

	const first = merged[0];
	const line = findLineBounds(text, first.start);
	const trimmedLine = trimHorizontalBounds(text, line.start, line.end);

	let winStart = trimmedLine.start;
	let winEnd = trimmedLine.end;

	if (winEnd - winStart > maxChars) {
		const lead = Math.floor(maxChars * 0.35);
		winStart = Math.max(trimmedLine.start, first.start - lead);
		winEnd = Math.min(trimmedLine.end, winStart + maxChars);

		if (winEnd === trimmedLine.end) {
			winStart = Math.max(trimmedLine.start, winEnd - maxChars);
		}

		// Snap window boundaries slightly inward to word breaks when safe.
		if (winStart > trimmedLine.start) {
			const nextSpace = text.indexOf(' ', winStart);
			if (nextSpace !== -1 && nextSpace < first.start && nextSpace - winStart <= 16) {
				winStart = nextSpace + 1;
			}
		}
		if (winEnd < trimmedLine.end) {
			const prevSpace = text.lastIndexOf(' ', winEnd);
			if (prevSpace > first.end && winEnd - prevSpace <= 16) {
				winEnd = prevSpace;
			}
		}
	}

	const prefix = winStart > trimmedLine.start ? '…' : '';
	const suffix = winEnd < trimmedLine.end ? '…' : '';
	const body = text.slice(winStart, winEnd);
	const snippet = `${prefix}${body}${suffix}`;
	const offsetShift = prefix.length - winStart;

	const highlights: MatchSpan[] = [];
	for (const span of merged) {
		if (span.end <= winStart) continue;
		if (span.start >= winEnd) break;
		const relStart = Math.max(span.start, winStart) + offsetShift;
		const relEnd = Math.min(span.end, winEnd) + offsetShift;
		if (relEnd > relStart) {
			highlights.push({ start: relStart, end: relEnd });
		}
	}

	return { snippet, highlights };
}

const JUNK_LEADING_LINE_PATTERN = /^(?:\d{1,4}|[\p{L}\p{N}])$/u;

export function buildChunkSnippet(
	text: string,
	charStart: number,
	charEnd: number,
	maxChars = 220
): SnippetResult {
	const safeStart = Math.max(0, Math.min(text.length, charStart));
	const safeEnd = Math.max(safeStart, Math.min(text.length, charEnd));
	if (safeEnd <= safeStart) {
		return { snippet: '', highlights: [] };
	}

	const rawChunk = text.slice(safeStart, safeEnd);
	const lines = rawChunk
		.split(/\r?\n/)
		.map((line) => line.replace(/\s+/g, ' ').trim())
		.filter((line) => line.length > 0);

	if (lines.length === 0) {
		return { snippet: '', highlights: [] };
	}

	// Skip leading bare page numbers (e.g. "11") or single-character labels (e.g. "a")
	// when substantive text follows in the same chunk.
	let firstSubstantive = 0;
	while (
		firstSubstantive < lines.length - 1 &&
		JUNK_LEADING_LINE_PATTERN.test(lines[firstSubstantive])
	) {
		firstSubstantive++;
	}

	const collapsed = lines.slice(firstSubstantive).join(' ');
	if (collapsed.length <= maxChars) {
		return { snippet: collapsed, highlights: [] };
	}

	let clipEnd = maxChars;
	const lastSpace = collapsed.lastIndexOf(' ', maxChars);
	if (lastSpace > Math.floor(maxChars * 0.6)) {
		clipEnd = lastSpace;
	}

	return {
		snippet: `${collapsed.slice(0, clipEnd).trimEnd()}…`,
		highlights: []
	};
}

export function splitHighlights(snippet: string, highlights: MatchSpan[]): HighlightSegment[] {
	if (snippet.length === 0) return [];
	const merged = normalizeSpans(highlights, snippet.length);
	if (merged.length === 0) {
		return [{ text: snippet, mark: false }];
	}

	const segments: HighlightSegment[] = [];
	let cursor = 0;

	for (const span of merged) {
		if (span.start > cursor) {
			segments.push({ text: snippet.slice(cursor, span.start), mark: false });
		}
		segments.push({ text: snippet.slice(span.start, span.end), mark: true });
		cursor = span.end;
	}

	if (cursor < snippet.length) {
		segments.push({ text: snippet.slice(cursor), mark: false });
	}

	return segments;
}
