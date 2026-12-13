/**
 * Recording-cleanup retake detection for the `cuts` / `polish` speech path (AI Clean Cut, Kinetic Typography, Layered Explainer). Deterministic, no model, no I/O.
 *
 * POLICY: FinalPost cleans a recording; it does not summarize it. Footage is removed only for fillers and dead air (stages/filters/autoTrim.ts, strictCleanup) and for FAILED ATTEMPTS
 * found here. Similar vocabulary, a shared topic, a recap, a list of parallel items or a deliberate repetition is never a retake. When the evidence below is not met, both are kept.
 *
 * A failed attempt is only recognised when the speaker IMMEDIATELY restarts it (nothing but hesitation sounds in between, at most `MAX_RESTART_GAP_SEC` of silence) and the restart
 * repeats the attempt's opening WORD FOR WORD:
 *  1. RESTART: attempt A is immediately followed by B, and either
 *       a. B begins with every word of A, A has `MIN_MATCH_TOKENS`+ words (2 when the ASR marked A as cut off with a dash / ellipsis) and a content word, AND there is evidence A
 *          failed: A is visibly unfinished (dash / ellipsis, or it stops on a dangling word: "We need to build a... We need to build a better product"), or B carries on past A's
 *          words while A has no sentence end ("I think this is a good I think this is a good product") or A is itself the restart of an earlier failed attempt (a chain).
 *          A COMPLETE sentence followed by the same sentence is never a retake ("This is really important. This is really important.", "We need to act. We need to act now."):
 *          a repeat alone is not evidence; or
 *       b. A and B share an opening of `MIN_MATCH_TOKENS`+ words with a content word, and A then stops after at most `MAX_ABANDON_TAIL` dangling words that cannot end a sentence
 *          (the, a, to, of, and, my ...): "I think this is the— I think this is a great product".
 *     A is removed and B (the later, fuller delivery) is kept. Chains (three attempts) resolve one restart at a time.
 *     NOT a restart: "It is not about the money, it is not about the fame" (A ends on a different content word, not a dangling word), a recap later in the video (not immediate).
 *  2. ABANDONED REPEAT: a complete delivery A is immediately followed by B, a shorter word-for-word repeat of A's opening that stops on a dangling word / dash and then pauses or
 *     ends: "I think this is a great product. I think this is a—". B is removed (the complete delivery wins).
 *  3. STUTTER: the same short function word twice in a row with no punctuation and under `STUTTER_GAP_SEC` between ("the the", "we we"). Content words ("location, location"),
 *     "that that", "had had", "is is" are never touched.
 * GUARDS: under `MIN_WORDS` words nothing is done; if the cuts would remove more than `maxRemovalFrac` of the source or more than `MAX_DROPPED_WORD_FRAC` of the words, nothing is
 * cut (a junk transcript must not gut the video). Cuts never reach into a kept word (`KEEP_GUARD_SEC`).
 */
import type {TimeRange, WordToken} from '../../types/blueprint.ts';
import {isHesitationToken} from './autoTrim.ts';
import {mergeTimeRanges, normalizeToken} from './scriptRetakeTrim.ts';
import {round} from './timeline.ts';

export type CleanupRetakeOptions = {
  sourceDurationSec: number;
  /** Silence kept before a removed attempt (clamped so it never reaches the previous kept word). */
  paddingSec?: number;
  /** Largest share of the source the retake cuts may remove; above it nothing is cut. */
  maxRemovalFrac?: number;
};

export type CleanupDecision = {kind: 'restart' | 'abandoned_repeat' | 'stutter'; removed: string; keptDelivery: string; start: number; end: number};

export type CleanupRetakeResult = {
  trimExclusions: TimeRange[];
  /** Every removed failed attempt (restarts + abandoned repeats + stutters). */
  droppedTakes: number;
  restarts: number;
  abandoned: number;
  stutters: number;
  decisions: CleanupDecision[];
  skipped?: 'sparse_speech' | 'would_remove_too_much';
};

const MIN_WORDS = 6;
const MIN_MATCH_TOKENS = 3;
const MAX_ATTEMPT_TOKENS = 40;
const MAX_ABANDON_TAIL = 2;
const MAX_RESTART_GAP_SEC = 10;
const BOUNDARY_GAP_SEC = 0.55;
const STUTTER_GAP_SEC = 0.35;
const KEEP_GUARD_SEC = 0.02;
const DEFAULT_PAD = 0.06;
const DEFAULT_MAX_REMOVAL = 0.3;
/** Every drop needs a word-for-word restart, so a short clip that is half failed attempt is legitimate; a transcript where most words are "repeats" is an ASR loop, and nothing is cut. */
const MAX_DROPPED_WORD_FRAC = 0.6;
const MIN_CUT_SEC = 0.05;

/** Words that are not content (for "has a content word"). */
const NON_CONTENT = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about', 'into', 'than', 'if', 'because', 'as',
  'is', 'are', 'was', 'were', 'be', 'been', 'am', "i'm", 'im', 'do', 'does', 'did', 'have', 'has', 'had', 'will', 'would', 'can', 'could', 'just', 'very', 'really', 'not',
  'it', 'its', "it's", 'this', 'that', 'these', 'those', 'i', 'you', 'we', 'they', 'he', 'she', 'me', 'us', 'them', 'my', 'your', 'our', 'their', 'his', 'her',
  'what', 'which', 'who', 'how', 'when', 'where', 'there', 'here', 'then', 'now',
]);
/** Words a sentence cannot end on: an attempt that stops on one of these was cut off. Pronouns (this / that / it / them) are left out: "I love this." is complete. */
const DANGLING = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about', 'into', 'than', 'and', 'or', 'but', 'if', 'because',
  'my', 'your', 'our', 'their', 'his', 'her', 'its', 'is', 'are', 'was', 'were',
]);
/** Function words whose immediate double is a stutter. */
const STUTTER_WORDS = new Set(['the', 'a', 'an', 'to', 'of', 'and', 'i', 'we', 'you', 'they', 'it', 'in', 'on', 'for', 'with', 'my', 'our', 'your', 'this', 'so', 'but', 'or']);

const ABANDON_MARK = /(?:[—–-]|…|\.\.\.)["')\]]*$/u;
const TERMINAL = /[.!?]["')\]]*$/u;

type Tok = {word: WordToken; norm: string; raw: string};

const isContent = (norm: string): boolean => !NON_CONTENT.has(norm) && norm.length > 1;
const abandoned = (tok: Tok): boolean => ABANDON_MARK.test(tok.raw);
const terminal = (tok: Tok): boolean => !abandoned(tok) && TERMINAL.test(tok.raw);
const text = (toks: readonly Tok[]): string => toks.map(tok => tok.raw).join(' ');

/** The removable failed attempts in `words` as trim exclusions (see the header). Pure. */
export function cleanupRetakeExclusions(words: readonly WordToken[], options: CleanupRetakeOptions): CleanupRetakeResult {
  const duration = Math.max(0, options.sourceDurationSec);
  const empty = (skipped?: CleanupRetakeResult['skipped']): CleanupRetakeResult => ({trimExclusions: [], droppedTakes: 0, restarts: 0, abandoned: 0, stutters: 0, decisions: [], ...(skipped ? {skipped} : {})});
  // Hesitation sounds are transparent ("I think this is a, um, I think this is a good product" is one restart); they are cut by the filler pass anyway.
  const toks: Tok[] = [...words]
    .sort((a, b) => a.start - b.start)
    .map(word => ({word, norm: normalizeToken(word.text), raw: word.text.trim()}))
    .filter(tok => tok.norm && !isHesitationToken(tok.raw));
  if (toks.length < MIN_WORDS || duration <= 0) return empty('sparse_speech');

  const dropped = new Array<boolean>(toks.length).fill(false);
  /** Token indexes where a kept restart begins (so a later restart of THAT delivery is a chain of attempts). */
  const restartStarts = new Set<number>();
  const decisions: CleanupDecision[] = [];
  let restarts = 0;
  let abandonedCount = 0;
  let stutters = 0;
  const anyDropped = (from: number, to: number) => dropped.slice(from, to).some(Boolean);
  const contentIn = (from: number, to: number) => toks.slice(from, to).filter(tok => isContent(tok.norm)).length;
  const matchLen = (i: number, j: number, max: number) => {
    let k = 0;
    while (k < max && j + k < toks.length && toks[i + k]!.norm === toks[j + k]!.norm) k += 1;
    return k;
  };
  const endsAtBoundary = (last: number) => last + 1 >= toks.length || terminal(toks[last]!) || abandoned(toks[last]!) || toks[last + 1]!.word.start - toks[last]!.word.end >= BOUNDARY_GAP_SEC;

  for (let j = 1; j < toks.length; j += 1) {
    if (dropped[j] || toks[j]!.word.start - toks[j - 1]!.word.end > MAX_RESTART_GAP_SEC) continue;
    for (let length = Math.min(MAX_ATTEMPT_TOKENS, j); length >= 1; length -= 1) {
      const i = j - length;
      if (toks[i]!.norm !== toks[j]!.norm || anyDropped(i, j)) continue;
      const k = matchLen(i, j, length);
      const last = toks[j - 1]!;
      const cutOff = abandoned(last);
      const dangling = DANGLING.has(last.norm);
      let restart = false;
      if (k === length) {
        // (1a) B begins with all of A. A repeat alone is NOT evidence (emphasis repeats whole sentences): A must be visibly unfinished, or B must carry on past A's words while A
        // either has no sentence end or is itself the restart of an earlier failed attempt (a chain of attempts).
        const enough = length >= MIN_MATCH_TOKENS || (length >= 2 && cutOff);
        const unfinished = cutOff || dangling;
        const carriesOn = j + length < toks.length && !endsAtBoundary(j + length - 1);
        const chained = restartStarts.has(i);
        restart = enough && contentIn(i, j) >= 1 && (unfinished || (carriesOn && (!terminal(last) || chained)));
      } else if (k >= MIN_MATCH_TOKENS && contentIn(i, i + k) >= 1 && length - k <= MAX_ABANDON_TAIL && !terminal(last)) {
        // (1b) A shares B's opening, then stops on dangling words only
        restart = toks.slice(i + k, j).every(tok => DANGLING.has(tok.norm));
      }
      if (restart) {
        for (let x = i; x < j; x += 1) dropped[x] = true;
        restartStarts.add(j);
        restarts += 1;
        decisions.push({kind: 'restart', removed: text(toks.slice(i, j)), keptDelivery: text(toks.slice(j, Math.min(toks.length, j + length + 6))), start: round(toks[i]!.word.start), end: round(last.word.end)});
        break;
      }
      // (2) a shorter repeat of A's opening right after a complete A, which stops on a dangling word / dash and then pauses or ends
      if (k < length && k >= MIN_MATCH_TOKENS - (abandoned(toks[j + k - 1]!) ? 1 : 0) && k >= 2 && contentIn(i, i + k) >= 1 && contentIn(i + k, j) >= 1 && (terminal(last) || endsAtBoundary(j - 1))) {
        const fragLast = toks[j + k - 1]!;
        if ((DANGLING.has(fragLast.norm) || abandoned(fragLast)) && endsAtBoundary(j + k - 1) && !anyDropped(j, j + k)) {
          for (let x = j; x < j + k; x += 1) dropped[x] = true;
          abandonedCount += 1;
          decisions.push({kind: 'abandoned_repeat', removed: text(toks.slice(j, j + k)), keptDelivery: text(toks.slice(i, j)), start: round(toks[j]!.word.start), end: round(fragLast.word.end)});
          break;
        }
      }
    }
  }
  // (3) stutters
  for (let i = 0; i + 1 < toks.length; i += 1) {
    const a = toks[i]!;
    const b = toks[i + 1]!;
    if (dropped[i] || dropped[i + 1] || a.norm !== b.norm || !STUTTER_WORDS.has(a.norm) || /[,;:.!?]["')\]]*$/u.test(a.raw) || b.word.start - a.word.end >= STUTTER_GAP_SEC) continue;
    dropped[i] = true;
    stutters += 1;
    decisions.push({kind: 'stutter', removed: a.raw, keptDelivery: `${b.raw} ${toks[i + 2]?.raw ?? ''}`.trim(), start: round(a.word.start), end: round(a.word.end)});
  }

  const droppedWords = dropped.filter(Boolean).length;
  if (droppedWords === 0) return empty();
  const pad = Math.max(0, options.paddingSec ?? DEFAULT_PAD);
  const cuts: TimeRange[] = [];
  for (let a = 0; a < toks.length; a += 1) {
    if (!dropped[a]) continue;
    let b = a;
    while (b + 1 < toks.length && dropped[b + 1]) b += 1;
    const prev = a > 0 ? toks[a - 1]!.word : null;
    const next = b + 1 < toks.length ? toks[b + 1]!.word : null;
    // the pause before the attempt stays (rhythm); the dead air between the attempt and the kept delivery goes with it
    const from = Math.max(prev ? prev.end + KEEP_GUARD_SEC : 0, toks[a]!.word.start - pad);
    const to = next ? next.start - KEEP_GUARD_SEC : Math.min(duration, toks[b]!.word.end + pad);
    if (to - from >= MIN_CUT_SEC) cuts.push({start: round(Math.max(0, from)), end: round(Math.min(duration, to))});
    a = b;
  }
  const merged = mergeTimeRanges(cuts);
  const removed = merged.reduce((total, range) => total + (range.end - range.start), 0);
  if (removed / duration > (options.maxRemovalFrac ?? DEFAULT_MAX_REMOVAL) || droppedWords / toks.length > MAX_DROPPED_WORD_FRAC) return empty('would_remove_too_much');
  return {trimExclusions: merged, droppedTakes: restarts + abandonedCount + stutters, restarts, abandoned: abandonedCount, stutters, decisions};
}
