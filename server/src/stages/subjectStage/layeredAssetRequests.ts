/**
 * LAYERED EXPLAINER ASSET REQUESTS (2026-12-07 P3, experimental; behind POLISH_LAYERED_EXPLAINER_ASSETS, default OFF).
 *
 * The layered explainer needs MANY real visuals (screenshots, chats, analytics, receipts, photos...). Before the composition is planned, this asks the creator for a substantial,
 * varied, transcript-grounded collection, through the EXISTING labeled-asset brief (LabeledAssetBrief slots -> the app's upload / skip screen -> labeledAssetBindings -> re-analyze).
 * It is not a second asset system: it only decides WHICH slots the brief carries for this style.
 *
 * Pure and deterministic (no I/O, no model call): sections from the cleaned transcript, cue lexicons per asset category, a duration-based target, variety and de-duplication.
 * Ids are stable for the same cleaned transcript, so the resume pass binds the same slots.
 *
 * Honesty rules carried on every request:
 *   evidence = true   the asset must be the creator's REAL item (their analytics, their chats, their receipts...). FinalPost never fabricates it; if it is skipped the moment is
 *                     edited without it (fallback 'none').
 *   evidence = false  contextual imagery: if skipped, licensed stock or a clearly illustrative graphic may stand in (fallback 'licensed_stock' / 'illustrative_graphic').
 */
import type {LabeledAssetBrief, LabeledAssetKind, LabeledAssetSlot} from '../broll/labeledAssetBrief.ts';
import {askKey, brandLabelsIn} from '../broll/labeledAssetBrief.ts';
import type {CaptionWordLike} from '../broll/klipyContextQuery.ts';

export type LayeredVisualUse = 'behind_speaker' | 'split_screen' | 'full_frame_broll' | 'device_frame' | 'chat_panel' | 'logo_card';
export type AssetRequestCategory =
  | 'analytics' | 'chat' | 'app_interface' | 'website' | 'transaction' | 'product_photo' | 'before_after' | 'logo' | 'person_photo' | 'document' | 'claim_evidence' | 'context_photo';
export type AssetFallback = 'none' | 'licensed_stock' | 'illustrative_graphic';

export type LayeredAssetSection = {index: number; startSec: number; endSec: number; text: string};
export type LayeredAssetRequest = {
  /** stable group id: one ask (`lx_s3_chat`) */
  groupId: string;
  category: AssetRequestCategory;
  kind: LabeledAssetKind;
  /** short, specific tag the app shows on each upload slot */
  label: string;
  /** the full sentence asked of the creator: what, how many, for which moment */
  ask: string;
  /** why the edit wants it (the spoken line it supports) */
  reason: string;
  quantity: number;
  section: LayeredAssetSection;
  visualUse: LayeredVisualUse;
  essential: boolean;
  evidence: boolean;
  fallback: AssetFallback;
};

// ------------------------------------------------------------------ the request volume (owner table, 2026-12-07)
export type AssetRequestTarget = {min: number; max: number; target: number};
/** The requested-asset range for a duration; `complexity` 0..1 (distinct asset categories + claim density) picks the point inside it. Over 150 s grows ~1 per 6 s, capped at 45. */
export function assetRequestTarget(durationSec: number, complexity = 0.5): AssetRequestTarget {
  const d = Math.max(0, durationSec);
  const [min, max] = d <= 30 ? [8, 12] : d <= 60 ? [12, 18] : d <= 90 ? [18, 25] : d <= 150 ? [25, 35] : [30, Math.min(45, Math.max(36, Math.round(30 + (d - 150) / 6)))];
  const c = Math.max(0, Math.min(1, complexity));
  return {min, max, target: Math.round(min + (max - min) * c)};
}

// ------------------------------------------------------------------ sections (sentences merged to ~5-12 s)
export function transcriptSections(words: readonly CaptionWordLike[], opts: {minSec?: number; maxSec?: number} = {}): LayeredAssetSection[] {
  const minSec = opts.minSec ?? 5, maxSec = opts.maxSec ?? 12;
  const sentences: Array<{start: number; end: number; words: string[]}> = [];
  let cur: {start: number; end: number; words: string[]} | null = null;
  for (const w of words) {
    if (!cur) cur = {start: w.start, end: w.end, words: []};
    cur.words.push(w.text); cur.end = w.end;
    if (/[.!?]["')\]]?$/.test(w.text.trim())) { sentences.push(cur); cur = null; }
  }
  if (cur) sentences.push(cur);
  const out: LayeredAssetSection[] = [];
  let acc: {start: number; end: number; words: string[]} | null = null;
  for (const s of sentences) {
    if (acc && (acc.end - acc.start >= minSec || s.end - acc.start > maxSec)) { out.push({index: out.length, startSec: acc.start, endSec: acc.end, text: acc.words.join(' ')}); acc = null; }
    acc = acc ? {start: acc.start, end: s.end, words: [...acc.words, ...s.words]} : {...s, words: [...s.words]};
  }
  if (acc) {
    const last = out[out.length - 1];
    if (last && acc.end - acc.start < 2.5) { last.endSec = acc.end; last.text = `${last.text} ${acc.words.join(' ')}`; }
    else out.push({index: out.length, startSec: acc.start, endSec: acc.end, text: acc.words.join(' ')});
  }
  return out;
}

// ------------------------------------------------------------------ cue lexicons (whole words, lower case)
type Rule = {category: AssetRequestCategory; re: RegExp};
const RULES: Rule[] = [
  {category: 'analytics', re: /\b(analytics|retention|views?|subscribers?|followers?|watch ?time|ctr|click[- ]?through|engagement|impressions|reach|metrics?|stats?|statistics|dashboard|chart|graph|growth|conversions?|revenue|sales)\b/},
  {category: 'chat', re: /\b(messages?|messaged|dms?|chats?|chatted|conversations?|texts?|texted|whatsapp|messenger|comments?|replied|reply|inbox|discuss(?:ed|ing)?|group chat)\b/},
  {category: 'app_interface', re: /\b(apps?|application|software|tool|tools|feature|features|interface|settings|button|platform|studio|editor)\b/},
  {category: 'website', re: /\b(website|websites|site|landing page|web ?page|page|link|google|search(?:ed)?|online store)\b/},
  {category: 'transaction', re: /\b(payments?|paid|pay|receipts?|orders?|ordered|invoices?|transactions?|transfer(?:red)?|refund|checkout|purchased?|bought|bank|qr)\b/},
  {category: 'product_photo', re: /\b(products?|items?|device|phone|laptop|camera|package|packaging|delivery|dress|shoes|merch)\b/},
  // a before / after CONTRAST: both words in the section, or an explicit change phrase ("before you transfer" alone is not one)
  {category: 'before_after', re: /\b(?:before\b[\s\S]*\bafter|after\b[\s\S]*\bbefore|used to|transformation|transformed)\b/},
  {category: 'document', re: /\b(documents?|contract|emails?|letter|report|certificate|policy|terms|proof|screenshot)\b/},
];
const CLAIM = /(\d[\d,.]*\s*(%|percent|x|times|k|m|million|thousand|billion|dollars?|rs\.?|rupees?)?|\b(million|thousand|billion|hundred|double[ds]?|tripled?|half)\b)/i;
const KNOWN_BRANDS = /^(google|meta|facebook|instagram|tiktok|youtube|amazon|apple|microsoft|openai|chatgpt|figma|notion|stripe|shopify|nike|tesla|whatsapp|messenger|esewa|khalti|daraz|netflix|spotify|canva|capcut)$/i;
/** sentence-initial capitals ("For", "Check") are not names; "YouTuber" is a role, not a brand */
const COMMON_CAPS = /^(for|check|please|last|then|that|this|always|before|after|one|red|so|i|it|they|we|you|a|an|the|youtuber|youtubers|instagrammer|tiktoker|creator|creators|business|page|seller|bank|qr)$/i;
/** a brand / name from brandLabelsIn: a known brand -> logo; a two-word name -> person; a single unknown capitalised word NOT at a sentence start -> a person / channel; else dropped */
function classifyName(label: string, text: string): 'logo' | 'person_photo' | undefined {
  const parts = label.split(/\s+/);
  if (parts.some(p => KNOWN_BRANDS.test(p))) return parts.length === 1 || parts.every(p => KNOWN_BRANDS.test(p)) ? 'logo' : undefined;
  if (parts.some(p => COMMON_CAPS.test(p))) return undefined;
  if (parts.length >= 2) return 'person_photo';
  const atStart = new RegExp(`(^|[.!?]\\s+)${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text);
  return atStart ? undefined : 'person_photo';
}

/** per category: kind, visual use, quantity range, evidence, wording */
const SPEC: Record<AssetRequestCategory, {kind: LabeledAssetKind; use: LayeredVisualUse; q: [number, number]; evidence: boolean; fallback: AssetFallback; one: string; noun: string; cueLabel: boolean; why: string}> = {
  analytics: {kind: 'screenshot', use: 'split_screen', q: [1, 2], evidence: true, fallback: 'none', one: 'analytics screenshot', cueLabel: true, noun: 'analytics screenshot', why: 'shown large beside you so the number reads'},
  chat: {kind: 'screenshot', use: 'chat_panel', q: [3, 4], evidence: true, fallback: 'none', one: 'chat screenshot', cueLabel: false, noun: 'message / chat screenshots', why: 'shown as a panel behind you while you describe the conversation'},
  app_interface: {kind: 'screenshot', use: 'device_frame', q: [3, 5], evidence: true, fallback: 'illustrative_graphic', one: 'app screenshot', cueLabel: true, noun: 'app / tool screenshots', why: 'shown in a phone frame while you walk through it'},
  website: {kind: 'screenshot', use: 'behind_speaker', q: [2, 3], evidence: true, fallback: 'illustrative_graphic', one: 'website screenshot', cueLabel: true, noun: 'website / page screenshots', why: 'shown behind you as you mention it'},
  transaction: {kind: 'screenshot', use: 'behind_speaker', q: [2, 3], evidence: true, fallback: 'none', one: 'payment screenshot', cueLabel: false, noun: 'receipt / order / payment screenshots', why: 'shown behind you as proof of the transaction'},
  product_photo: {kind: 'product', use: 'full_frame_broll', q: [2, 4], evidence: false, fallback: 'licensed_stock', one: 'product photo', cueLabel: true, noun: 'product photos', why: 'shown full-screen while you talk about it'},
  before_after: {kind: 'other', use: 'split_screen', q: [2, 2], evidence: true, fallback: 'none', one: 'before-and-after pair', cueLabel: false, noun: 'before-and-after pair', why: 'shown side by side'},
  logo: {kind: 'logo', use: 'logo_card', q: [1, 1], evidence: false, fallback: 'illustrative_graphic', one: 'logo', cueLabel: false, noun: 'logo', why: 'shown as a card when you name it'},
  person_photo: {kind: 'person', use: 'behind_speaker', q: [1, 2], evidence: true, fallback: 'none', one: 'photo', cueLabel: false, noun: 'photo', why: 'shown behind you when you mention them'},
  document: {kind: 'screenshot', use: 'split_screen', q: [1, 2], evidence: true, fallback: 'none', one: 'document screenshot', cueLabel: true, noun: 'document / email screenshots', why: 'shown large beside you as supporting evidence'},
  claim_evidence: {kind: 'screenshot', use: 'split_screen', q: [1, 1], evidence: true, fallback: 'none', one: 'proof of the number', cueLabel: false, noun: 'proof of the number', why: 'the claim reads stronger with its source on screen'},
  context_photo: {kind: 'broll_clip', use: 'full_frame_broll', q: [2, 3], evidence: false, fallback: 'licensed_stock', one: 'photo or clip', cueLabel: false, noun: 'photos or short clips', why: 'full-screen B-roll for this moment'},
};
/** asks of a category per video (logos / names: one per distinct name; context photos: one per section) */
const MAX_GROUPS: Record<AssetRequestCategory, number> = {analytics: 2, chat: 2, app_interface: 2, website: 2, transaction: 2, product_photo: 2, before_after: 1, logo: 99, person_photo: 99, document: 1, claim_evidence: 2, context_photo: 99};
/** priority when trimming to the target (evidence first, generic context last) */
const PRIORITY: AssetRequestCategory[] = ['analytics', 'chat', 'transaction', 'claim_evidence', 'app_interface', 'document', 'before_after', 'website', 'person_photo', 'product_photo', 'logo', 'context_photo'];

const fmt = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.round(Math.max(0, s)) % 60).padStart(2, '0')}`;
const quote = (text: string, n = 80) => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const range = (q: number, hi: number) => (hi > q ? `${q}–${hi}` : `${q}`);

export type LayeredAssetPlan = {
  target: AssetRequestTarget;
  complexity: number;
  sections: LayeredAssetSection[];
  requests: LayeredAssetRequest[];
  /** sum of quantities = upload slots asked */
  totalAssets: number;
  /** requests per category, for variety reporting */
  byCategory: Partial<Record<AssetRequestCategory, number>>;
};

/** Plan the request collection for a layered explainer from the cleaned transcript. */
export function planLayeredAssetRequests(input: {words: readonly CaptionWordLike[]; outputDurationSec: number}): LayeredAssetPlan {
  const sections = transcriptSections(input.words);
  const raw: LayeredAssetRequest[] = [];
  const make = (section: LayeredAssetSection, category: AssetRequestCategory, cue: string | undefined, labelOverride?: string): LayeredAssetRequest => {
    const s = SPEC[category];
    const when = `${fmt(section.startSec)}–${fmt(section.endSec)}`;
    const said = `“${quote(section.text)}” (${when})`;
    const name = labelOverride ?? '';
    const cap = (t: string) => `${t[0]!.toUpperCase()}${t.slice(1)}`;
    const label = category === 'logo' ? `${name} logo` : category === 'person_photo' ? `Photo of ${name}` : category === 'claim_evidence' ? name
      : category === 'context_photo' ? `B-roll for ${when}` : `${cap(s.one)}${s.cueLabel && cue && !s.one.includes(cue.toLowerCase()) ? `: ${cue.toLowerCase()}` : ''} (${when})`;
    const q = s.q[0];
    const many = s.q[1] > 1 ? s.noun : s.one;
    const ask =
      category === 'logo' ? `Upload the ${name} logo for when you name it at ${when}.`
      : category === 'person_photo' ? `Upload 1–2 photos of ${name} (only photos you have the right to use) for ${when}.`
      : category === 'claim_evidence' ? `Upload the screenshot or source that backs up the number you say in ${said}.`
      : category === 'context_photo' ? `Upload ${range(s.q[0], s.q[1])} photos or short clips that illustrate ${said}.`
      : category === 'before_after' ? `Upload a before-and-after pair (the before image and the after image) for ${said}.`
      : `Upload ${s.q[1] > 1 ? `${range(s.q[0], s.q[1])} ` : 'the '}${many}${cue && s.cueLabel ? ` showing the ${cue.toLowerCase()}` : ''} for ${said}.`;
    const reason = `${s.why[0]!.toUpperCase()}${s.why.slice(1)}. ${s.evidence ? 'It must be your real one: FinalPost never invents screenshots, chats, numbers or receipts; skip it if you do not have it.' : 'If you skip it, licensed stock or a clearly illustrative graphic may be used instead.'}`;
    return {groupId: `lx_s${section.index}_${category}${cue ? `_${cue.replace(/[^a-z0-9]+/gi, '').toLowerCase().slice(0, 16)}` : ''}`, category, kind: s.kind, label, ask, reason, quantity: q, section, visualUse: s.use,
      essential: s.evidence && category !== 'person_photo' && category !== 'app_interface' && category !== 'website', evidence: s.evidence, fallback: s.fallback};
  };
  for (const section of sections) {
    const lower = section.text.toLowerCase();
    for (const rule of RULES) {
      const m = lower.match(rule.re);
      if (m) raw.push(make(section, rule.category, m[1] ?? m[0]));
    }
    if (CLAIM.test(section.text)) raw.push(make(section, 'claim_evidence', undefined, `Proof: “${quote(section.text.match(new RegExp(`[^.?!]*${CLAIM.source}[^.?!]*`, 'i'))?.[0] ?? section.text, 48)}”`));
    for (const brand of brandLabelsIn(section.text)) {
      const kind = classifyName(brand, section.text);
      if (kind) raw.push(make(section, kind, undefined, brand));
    }
    raw.push(make(section, 'context_photo', undefined));
  }
  // one ask per asset (askKey: "YouTube logo" twice = one ask); context photos keep one per section
  const seen = new Set<string>();
  let requests = raw.filter(r => { const key = r.category === 'context_photo' ? r.groupId : `${r.category}:${askKey({kind: r.kind, label: r.label})}`; if (seen.has(key)) return false; seen.add(key); return true; });
  // one story beat per ask: at most MAX_GROUPS asks of a category across the video (the first mentions win), so a word repeated in every section ("pay", "paid") does not
  // turn into six identical payment asks; only the FIRST ask of an evidence category is essential (the rest are optional extras)
  const perCat = new Map<AssetRequestCategory, number>();
  requests = requests.filter(r => { if (r.category === 'context_photo' || r.category === 'logo' || r.category === 'person_photo') return true; const n = (perCat.get(r.category) ?? 0) + 1; perCat.set(r.category, n); return n <= MAX_GROUPS[r.category]; });
  const firstOf = new Set<AssetRequestCategory>();
  for (const r of requests) { if (r.essential && firstOf.has(r.category)) r.essential = false; firstOf.add(r.category); }
  // logos / names are one-per-asset across the video
  const nameSeen = new Set<string>();
  requests = requests.filter(r => (r.category === 'logo' || r.category === 'person_photo') ? (nameSeen.has(r.label.toLowerCase()) ? false : (nameSeen.add(r.label.toLowerCase()), true)) : true);

  const distinct = new Set(requests.filter(r => r.category !== 'context_photo').map(r => r.category)).size;
  const claims = requests.filter(r => r.evidence).length;
  const complexity = Math.min(1, distinct / 8 * 0.6 + Math.min(1, claims / Math.max(1, sections.length)) * 0.4);
  const target = assetRequestTarget(input.outputDurationSec, complexity);
  const total = () => requests.reduce((s, r) => s + r.quantity, 0);
  // too few: raise quantities toward each spec's upper bound (evidence first), never past it
  for (const cat of PRIORITY) for (const r of requests) {
    if (total() >= target.target) break;
    if (r.category === cat) r.quantity = Math.min(SPEC[cat].q[1], r.quantity + Math.max(0, target.target - total()));
  }
  // too many: drop the lowest-priority, non-essential asks (latest sections first), then shrink quantities
  const rank = (r: LayeredAssetRequest) => PRIORITY.indexOf(r.category);
  // full-frame B-roll is part of the style: keep a context ask for at least every third section (spread over the video), never trimmed
  const ctx = requests.filter(r => r.category === 'context_photo');
  const keepCtx = new Set(ctx.filter((_, i) => i % 3 === 1 || ctx.length < 3));
  while (total() > target.max) {
    const victim = [...requests].filter(r => !r.essential && !keepCtx.has(r)).sort((a, b) => rank(b) - rank(a) || b.section.index - a.section.index)[0];
    if (!victim) break;
    if (victim.quantity > SPEC[victim.category].q[0]) victim.quantity -= 1; else requests = requests.filter(r => r !== victim);
  }
  // variety: no category above 40 % of the asked assets (context photos shrink first)
  for (const cat of PRIORITY.slice().reverse()) {
    while (requests.filter(r => r.category === cat).reduce((s, r) => s + r.quantity, 0) > Math.ceil(0.4 * total()) && requests.some(r => r.category === cat && !r.essential)) {
      const r = requests.filter(x => x.category === cat && !x.essential).sort((a, b) => b.section.index - a.section.index)[0]!;
      if (r.quantity > 1) r.quantity -= 1; else requests = requests.filter(x => x !== r);
    }
  }
  const byCategory: Partial<Record<AssetRequestCategory, number>> = {};
  for (const r of requests) byCategory[r.category] = (byCategory[r.category] ?? 0) + r.quantity;
  return {target, complexity: +complexity.toFixed(2), sections, requests, totalAssets: total(), byCategory};
}

/**
 * The plan as the EXISTING labeled-asset brief: one slot per upload (a group of `quantity` sibling slots shares its `groupId`, as WP26 logo groups do), `required` = essential
 * (the edit waits until it is uploaded OR skipped: skipping is always allowed), the honesty fields carried on the slot. Prior statuses (uploads / skips from the app) are kept by id.
 */
export function layeredExplainerAssetBrief(input: {words: readonly CaptionWordLike[]; outputDurationSec: number; prior?: LabeledAssetBrief}): {brief: LabeledAssetBrief; plan: LayeredAssetPlan} {
  const plan = planLayeredAssetRequests(input);
  const priorById = new Map((input.prior?.slots ?? []).map(s => [s.id, s] as const));
  const slots: LabeledAssetSlot[] = [];
  for (const r of plan.requests) for (let i = 0; i < r.quantity; i++) {
    const id = `${r.groupId}_${i + 1}`;
    const prior = priorById.get(id);
    slots.push({
      id, label: r.quantity > 1 ? `${r.label} (${i + 1} of ${r.quantity})` : r.label, kind: r.kind, reason: `${r.ask} ${r.reason}`,
      startSec: r.section.startSec, endSec: r.section.endSec, accept: r.kind === 'broll_clip' || r.kind === 'product' ? ['image', 'video'] : ['image'], spokenHint: quote(r.section.text, 120),
      status: prior?.status ?? 'needed', ...(prior?.userAssetId ? {userAssetId: prior.userAssetId} : {}),
      quantity: r.quantity, groupId: r.groupId, required: r.essential && i === 0, motionIntent: `layered_${r.visualUse}`,
      visualUse: r.visualUse, evidence: r.evidence, fallback: r.fallback, ask: r.ask, category: r.category,
    });
  }
  return {brief: {version: 1, outputDurationSec: input.outputDurationSec, slots}, plan};
}

/**
 * P4 (high-volume intake without a model call per asset): the uploads that ANSWER a layered request, by url, described by the request itself. The app sends one binding per
 * answered slot (assetUrl) or one per group (assetUrls); the answered brief (priorAssetBrief) holds what each slot asked for. Only layered slots (`lx_` ids) count.
 * The result feeds stages/broll/userBrollDescribe.ts describeUserBrollAssets({known}): those assets get no Gemini describe call.
 */
export function knownLayeredUploads(
  bindings: ReadonlyArray<{slotId?: string; groupId?: string; status: string; assetUrl?: string; assetUrls?: readonly string[]; label?: string}>,
  prior?: {slots: ReadonlyArray<LabeledAssetSlot>},
): Map<string, {description: string}> {
  const out = new Map<string, {description: string}>();
  const slotById = new Map((prior?.slots ?? []).map(s => [s.id, s] as const));
  const describe = (slot: LabeledAssetSlot | undefined, label: string | undefined) =>
    slot ? `${slot.label}. ${slot.ask ?? slot.reason}`.slice(0, 400) : (label ?? 'Creator asset for a layered explainer request');
  for (const b of bindings) {
    if (b.status !== 'uploaded') continue;
    if (b.slotId && b.slotId.startsWith('lx_') && b.assetUrl) out.set(b.assetUrl.trim(), {description: describe(slotById.get(b.slotId), b.label)});
    if (b.groupId && b.groupId.startsWith('lx_')) {
      const siblings = (prior?.slots ?? []).filter(s => s.groupId === b.groupId);
      (b.assetUrls ?? []).forEach((url, i) => out.set(url.trim(), {description: describe(siblings[i] ?? siblings[0], b.label)}));
    }
  }
  return out;
}
