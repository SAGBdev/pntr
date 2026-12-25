import type { ResolvedSearchMode } from './types';

const SLASH_REGEX_PATTERN = /^\/(.+)\/([dgimsuvy]*)$/;
const REGEX_META_PATTERN =
	/(?:\\[dDwWsSbB]|\.\*|\.\+|\[\^|\[[a-zA-Z0-9]-[a-zA-Z0-9]\]|\([^()]*\|[^()]*\)|^\^|\$$)/;
const QUOTED_PHRASE_PATTERN = /"[^"]+"/;

export function parseRegexQuery(query: string): { pattern: string; flags: string } {
	const trimmed = query.trim();
	const slashMatch = SLASH_REGEX_PATTERN.exec(trimmed);
	if (slashMatch) {
		const [, pattern, rawFlags] = slashMatch;
		return { pattern, flags: rawFlags || 'i' };
	}
	return { pattern: trimmed, flags: 'i' };
}

export function detectSearchMode(query: string, semanticAvailable: boolean): ResolvedSearchMode {
	const trimmed = query.trim();
	if (trimmed === '') return 'lexical';

	if (SLASH_REGEX_PATTERN.test(trimmed) || REGEX_META_PATTERN.test(trimmed)) {
		return 'regex';
	}

	if (QUOTED_PHRASE_PATTERN.test(trimmed)) {
		return 'lexical';
	}

	const words = trimmed.split(/\s+/).filter(Boolean);
	if (words.length <= 2) {
		return 'lexical';
	}

	return semanticAvailable ? 'hybrid' : 'lexical';
}
