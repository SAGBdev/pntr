import { getSubject, type PointerPayload } from '../pointer';
import { buildLineSnippet } from './snippet';
import {
	computePagePosition,
	getFileName,
	type MatchSpan,
	type SearchHit,
	type SearchOptions,
	type SearchResult
} from './types';

const K1 = 1.5;
const B = 0.75;
const DEFAULT_LIMIT = 50;
const MIN_PREFIX_LEN = 3;
const PREFIX_WEIGHT = 0.65;

// Accent-folded high-frequency Spanish & English function words filtered from
// unquoted BM25 queries (unless all query terms are stopwords). Quoted phrases
// always keep stopwords verbatim.
const STOPWORDS = new Set([
	// Spanish
	'a',
	'al',
	'algo',
	'ante',
	'aquel',
	'aquella',
	'aquellas',
	'aquellos',
	'asi',
	'bajo',
	'como',
	'con',
	'contra',
	'cual',
	'cuales',
	'cuando',
	'cuanto',
	'cuya',
	'cuyo',
	'de',
	'del',
	'desde',
	'donde',
	'e',
	'el',
	'ella',
	'ellas',
	'ellos',
	'en',
	'entre',
	'era',
	'eran',
	'es',
	'esa',
	'esas',
	'ese',
	'eso',
	'esos',
	'esta',
	'estaba',
	'estan',
	'estar',
	'estas',
	'este',
	'esto',
	'estos',
	'fue',
	'fueron',
	'ha',
	'hacia',
	'han',
	'hasta',
	'hay',
	'la',
	'las',
	'le',
	'les',
	'lo',
	'los',
	'mas',
	'me',
	'mi',
	'mis',
	'muy',
	'ni',
	'no',
	'nos',
	'o',
	'para',
	'pero',
	'por',
	'porque',
	'pues',
	'que',
	'quien',
	'quienes',
	'se',
	'segun',
	'ser',
	'si',
	'sin',
	'sino',
	'sobre',
	'solo',
	'son',
	'su',
	'sus',
	'tambien',
	'te',
	'tras',
	'tu',
	'tus',
	'u',
	'un',
	'una',
	'unas',
	'uno',
	'unos',
	'y',
	'ya',
	// English
	'about',
	'after',
	'an',
	'and',
	'are',
	'as',
	'at',
	'be',
	'been',
	'being',
	'between',
	'but',
	'by',
	'can',
	'could',
	'did',
	'do',
	'does',
	'for',
	'from',
	'had',
	'has',
	'have',
	'how',
	'if',
	'in',
	'into',
	'is',
	'it',
	'its',
	'may',
	'might',
	'nor',
	'not',
	'of',
	'on',
	'or',
	'our',
	'over',
	'should',
	'so',
	'that',
	'the',
	'their',
	'these',
	'they',
	'this',
	'those',
	'through',
	'to',
	'under',
	'up',
	'was',
	'we',
	'were',
	'what',
	'when',
	'where',
	'which',
	'who',
	'why',
	'will',
	'with',
	'would',
	'you',
	'your'
]);

const COMBINING_MARKS_PATTERN = /[\u0300-\u036f]/g;
const QUOTED_PHRASE_PATTERN = /"([^"]+)"/g;
const TOKEN_PATTERN = /[\p{L}\p{N}]+(?:\([\p{L}\p{N},]+\))?(?:[+#=-][\p{L}\p{N}]+)*[+#]*/gu;

export function foldText(text: string): string {
	return text.toLowerCase().normalize('NFD').replace(COMBINING_MARKS_PATTERN, '');
}

interface FoldedTextMap {
	folded: string;
	origStarts: number[];
	origEnds: number[];
}

function foldTextWithOffsets(text: string): FoldedTextMap {
	const parts: string[] = [];
	const origStarts: number[] = [];
	const origEnds: number[] = [];

	let i = 0;
	while (i < text.length) {
		const codePoint = text.codePointAt(i);
		const charLen = codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
		const end = i + charLen;
		const foldedChar = text
			.slice(i, end)
			.toLowerCase()
			.normalize('NFD')
			.replace(COMBINING_MARKS_PATTERN, '');

		if (foldedChar.length === 0) {
			if (origEnds.length > 0) {
				origEnds[origEnds.length - 1] = end;
			}
		} else {
			parts.push(foldedChar);
			for (let j = 0; j < foldedChar.length; j++) {
				origStarts.push(i);
				origEnds.push(end);
			}
		}

		i = end;
	}

	return {
		folded: parts.join(''),
		origStarts,
		origEnds
	};
}

interface TokenMatch {
	term: string;
	start: number;
	end: number;
}

function tokenizeFolded(folded: string): TokenMatch[] {
	const matches: TokenMatch[] = [];
	TOKEN_PATTERN.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TOKEN_PATTERN.exec(folded)) !== null) {
		const term = match[0];
		matches.push({
			term,
			start: match.index,
			end: match.index + term.length
		});
	}
	return matches;
}

interface IndexedDoc {
	fileIdx: number;
	path: string;
	fileName: string;
	subject: string;
	pageNum: number;
	text: string;
	folded: string;
	origStarts: number[];
	origEnds: number[];
	length: number;
}

interface Posting {
	docIdx: number;
	tf: number;
}

interface ParsedQuery {
	phrases: string[];
	terms: string[];
}

function parseLexicalQuery(query: string): ParsedQuery {
	const phrases: string[] = [];
	QUOTED_PHRASE_PATTERN.lastIndex = 0;
	let remaining = query.replace(QUOTED_PHRASE_PATTERN, (_, rawPhrase: string) => {
		const foldedPhrase = foldText(rawPhrase).trim().replace(/\s+/g, ' ');
		if (foldedPhrase !== '') {
			phrases.push(foldedPhrase);
		}
		return ' ';
	});

	for (const phrase of phrases) {
		remaining += ` ${phrase}`;
	}

	const rawTerms: string[] = [];
	const seen = new Set<string>();
	const foldedRemaining = foldText(remaining);
	for (const tok of tokenizeFolded(foldedRemaining)) {
		if (!seen.has(tok.term)) {
			seen.add(tok.term);
			rawTerms.push(tok.term);
		}
	}

	const filteredTerms = rawTerms.filter((term) => !STOPWORDS.has(term));
	// Only drop stopwords when at least one substantive term (or exact quoted phrase)
	// remains, so searching literally for a stopword still returns results.
	const terms = filteredTerms.length > 0 ? filteredTerms : rawTerms;

	return {
		phrases,
		terms
	};
}

function mapSpanToOriginal(map: FoldedTextMap, foldedStart: number, foldedEnd: number): MatchSpan {
	return {
		start: map.origStarts[foldedStart] ?? foldedStart,
		end: map.origEnds[foldedEnd - 1] ?? foldedEnd
	};
}

export class Bm25Index {
	private readonly docs: IndexedDoc[] = [];
	private readonly postings = new Map<string, Posting[]>();
	private readonly avgDocLen: number;

	constructor(payload: PointerPayload) {
		let totalLen = 0;

		for (let p = 0; p < payload.pages.length; p++) {
			const [fileIdx, pageNum, text] = payload.pages[p];
			const file = payload.files[fileIdx];
			if (!file) continue;

			const foldedMap = foldTextWithOffsets(text);
			const tokens = tokenizeFolded(foldedMap.folded);
			const docIdx = this.docs.length;

			this.docs.push({
				fileIdx,
				path: file.path,
				fileName: getFileName(file.path),
				subject: getSubject(file.path),
				pageNum,
				text,
				folded: foldedMap.folded,
				origStarts: foldedMap.origStarts,
				origEnds: foldedMap.origEnds,
				length: tokens.length
			});
			totalLen += tokens.length;

			const termCounts = new Map<string, number>();
			for (const tok of tokens) {
				termCounts.set(tok.term, (termCounts.get(tok.term) ?? 0) + 1);
			}

			for (const [term, tf] of termCounts) {
				let list = this.postings.get(term);
				if (!list) {
					list = [];
					this.postings.set(term, list);
				}
				list.push({ docIdx, tf });
			}
		}

		this.avgDocLen = this.docs.length > 0 ? totalLen / this.docs.length : 1;
	}

	search(query: string, options?: SearchOptions): SearchResult {
		const trimmed = query.trim();
		if (trimmed === '' || this.docs.length === 0) {
			return { mode: 'lexical', hits: [], totalMatches: 0, error: null };
		}

		const { phrases, terms } = parseLexicalQuery(trimmed);
		if (phrases.length === 0 && terms.length === 0) {
			return { mode: 'lexical', hits: [], totalMatches: 0, error: null };
		}

		const subjectFilter = options?.subject ?? null;
		const limit = options?.limit ?? DEFAULT_LIMIT;
		const numDocs = this.docs.length;
		const scores = new Map<number, number>();
		const matchedTerms = new Set<string>();

		for (const term of terms) {
			const matchingEntries: Array<{ list: Posting[]; weight: number; matchedTerm: string }> = [];
			const exactList = this.postings.get(term);
			if (exactList && exactList.length > 0) {
				matchingEntries.push({ list: exactList, weight: 1, matchedTerm: term });
			}

			if (term.length >= MIN_PREFIX_LEN) {
				for (const [indexedTerm, list] of this.postings) {
					if (indexedTerm !== term && indexedTerm.startsWith(term) && list.length > 0) {
						matchingEntries.push({ list, weight: PREFIX_WEIGHT, matchedTerm: indexedTerm });
					}
				}
			}

			for (const { list, weight, matchedTerm } of matchingEntries) {
				matchedTerms.add(matchedTerm);
				const df = list.length;
				const idf = Math.log(1 + (numDocs - df + 0.5) / (df + 0.5));

				for (const { docIdx, tf } of list) {
					const doc = this.docs[docIdx];
					if (subjectFilter !== null && doc.subject !== subjectFilter) continue;

					const normFactor = 1 - B + B * (doc.length / this.avgDocLen);
					const termScore = weight * idf * ((tf * (K1 + 1)) / (tf + K1 * normFactor));
					scores.set(docIdx, (scores.get(docIdx) ?? 0) + termScore);
				}
			}
		}

		const candidates: Array<{ doc: IndexedDoc; score: number }> = [];

		if (phrases.length > 0) {
			// Phrase queries require exact folded substring match on every quoted phrase.
			for (let docIdx = 0; docIdx < this.docs.length; docIdx++) {
				const doc = this.docs[docIdx];
				if (subjectFilter !== null && doc.subject !== subjectFilter) continue;

				let allPresent = true;
				for (const phrase of phrases) {
					if (doc.folded.indexOf(phrase) === -1) {
						allPresent = false;
						break;
					}
				}
				if (!allPresent) continue;

				candidates.push({ doc, score: scores.get(docIdx) ?? phrases.length });
			}
		} else {
			for (const [docIdx, score] of scores) {
				candidates.push({ doc: this.docs[docIdx], score });
			}
		}

		candidates.sort(
			(a, b) => b.score - a.score || a.doc.fileIdx - b.doc.fileIdx || a.doc.pageNum - b.doc.pageNum
		);

		const hits: SearchHit[] = [];
		const take = Math.min(limit, candidates.length);

		for (let i = 0; i < take; i++) {
			const { doc, score } = candidates[i];
			const ranges = this.collectHighlightRanges(doc, phrases, matchedTerms);
			const { snippet, highlights } = buildLineSnippet(doc.text, ranges);
			let firstOffset = 0;
			if (ranges.length > 0) {
				firstOffset = ranges[0].start;
				for (let r = 1; r < ranges.length; r++) {
					if (ranges[r].start < firstOffset) firstOffset = ranges[r].start;
				}
			}
			const { pagePosition, pageArea } = computePagePosition(doc.text, firstOffset);

			hits.push({
				fileIdx: doc.fileIdx,
				path: doc.path,
				fileName: doc.fileName,
				subject: doc.subject,
				pageNum: doc.pageNum,
				pagePosition,
				pageArea,
				snippet,
				highlights,
				score,
				sources: ['lexical']
			});
		}

		return {
			mode: 'lexical',
			hits,
			totalMatches: candidates.length,
			error: null
		};
	}

	private collectHighlightRanges(
		doc: IndexedDoc,
		phrases: string[],
		termSet: Set<string>
	): MatchSpan[] {
		const ranges: MatchSpan[] = [];

		for (const phrase of phrases) {
			let fromIdx = 0;
			while (fromIdx <= doc.folded.length - phrase.length) {
				const idx = doc.folded.indexOf(phrase, fromIdx);
				if (idx === -1) break;
				ranges.push(mapSpanToOriginal(doc, idx, idx + phrase.length));
				fromIdx = idx + phrase.length;
			}
		}

		if (termSet.size > 0) {
			for (const tok of tokenizeFolded(doc.folded)) {
				if (termSet.has(tok.term)) {
					ranges.push(mapSpanToOriginal(doc, tok.start, tok.end));
				}
			}
		}

		return ranges;
	}
}
