/**
 * Study creator-supplied clips AND stills so the director can place them
 * as motion-designed cards (not mystery URLs).
 *
 * Downloads each file, probes it, grabs stills, and asks Gemini for kind +
 * description + optional text regions (for document focus highlights).
 */

import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';

import {env} from '../../config/env.ts';
import {isGenericAssetDescription} from './userBrollContract.ts';
import {requestJson} from '../../lib/http.ts';
import {stageLogger} from '../../lib/logger.ts';
import {
  copyLocalFile,
  downloadToFile,
  isLocalMediaPath,
  type Workspace,
} from '../../lib/tempFiles.ts';
import {extractStillJpeg, probeImageSize, probeMedia, sampleStillGrid} from '../../media/ffmpeg.ts';
import {analyzeRgbSamples, isSolidFixtureUrl} from './solidStill.ts';

const log = stageLogger('stage-c-user-broll');

/** creator assets described by the paid vision model (one Gemini call each): unchanged */
const MAX_USER_BROLL = 12;
/**
 * 2026-12-08 (layered explainer, POLISH_LAYERED_EXPLAINER_ASSETS): assets that ANSWER a request of the layered asset brief are described by that request (what was asked, for which
 * moment, which visual use) plus the local probe (size, kind, solid check): no model call. Up to this many such assets per job (the brief asks 8-45); the paid describe cap above
 * still applies, unchanged, to any OTHER creator asset.
 */
export const MAX_USER_ASSETS_KNOWN = 48;
/** what the brief already says about an uploaded asset (the slot it answers) */
export type KnownUserAsset = {description: string; kind?: AssetKind};
const MAX_BYTES = 120 * 1024 * 1024;
const IMAGE_EXT = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.heic',
  '.heif',
]);

export type AssetKind = 'clip' | 'photo' | 'document' | 'tall';

export type AssetRegion = {
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type UserBrollAsset = {
  id: string;
  url: string;
  description: string;
  durationSec: number;
  width: number;
  height: number;
  kind: AssetKind;
  regions: AssetRegion[];
  /** WP1: false when the description is a generic placeholder (the model could not describe it). Absent on older callers. */
  described?: boolean;
  /** WP29: true when the still is solid / near-solid color (pixel analysis, else the fixture-URL heuristic). Such a still is never placed full-frame. Absent for videos. */
  solidLike?: boolean;
};

type GeminiResponse = {
  candidates?: Array<{
    content?: {parts?: Array<{text?: string}>};
  }>;
};

export async function describeUserBrollAssets(
  urls: string[],
  workspace: Workspace,
  opts: {known?: ReadonlyMap<string, KnownUserAsset>} = {},
): Promise<UserBrollAsset[]> {
  const all = [...new Set(urls.map(u => u.trim()).filter(Boolean))];
  // without `known`: exactly as before (the first MAX_USER_BROLL, each described by the model). With it: every known asset (up to MAX_USER_ASSETS_KNOWN, no model call) plus at most
  // MAX_USER_BROLL unknown ones (model), in upload order, so ids stay positional
  let unknownLeft = MAX_USER_BROLL, knownLeft = MAX_USER_ASSETS_KNOWN;
  const unique = opts.known
    ? all.filter(url => (opts.known!.has(url) ? knownLeft-- > 0 : unknownLeft-- > 0))
    : all.slice(0, MAX_USER_BROLL);
  if (unique.length === 0) {
    return [];
  }

  const out: UserBrollAsset[] = [];
  for (let i = 0; i < unique.length; i += 1) {
    const url = unique[i]!;
    const id = `ub_${i + 1}`;
    try {
      const asset = await describeOne(url, id, workspace, opts.known?.get(url));
      if (asset) {
        out.push(asset);
      }
    } catch (error) {
      log.warn({error, url: url.slice(0, 80), ext: extensionOf(url) || '(none)'}, 'user broll describe failed');
    }
  }
  return out;
}

async function describeOne(
  url: string,
  id: string,
  workspace: Workspace,
  known?: KnownUserAsset,
): Promise<UserBrollAsset | null> {
  const ext = extensionOf(url);
  const isImage = IMAGE_EXT.has(ext);
  // a still is saved WITHOUT an extension: ffmpeg then detects the real format from the bytes (a PNG / WebP / GIF uploaded as .jpg decodes; with the .jpg name the mjpeg decoder was forced and failed)
  const localPath = workspace.file(isImage ? `${id}_src_still` : `${id}_src${ext || '.mp4'}`);
  if (isLocalMediaPath(url)) {
    await copyLocalFile(url, localPath, {maxBytes: MAX_BYTES});
  } else {
    await downloadToFile(url, localPath, {maxBytes: MAX_BYTES});
  }

  let width = 1080;
  let height = 1920;
  let durationSec = 0;
  let stillProbed = false;
  if (!isImage) {
    const probe = await probeMedia(localPath);
    durationSec = probe.durationSec;
    width = probe.width || 1080;
    height = probe.height || 1920;
    if (durationSec < 0.6) {
      return null;
    }
  } else {
    const probe = await probeImageSize(localPath).catch(() => null);
    if (probe) {
      width = probe.width;
      height = probe.height;
      stillProbed = true;
    }
  }

  const frameA = workspace.file(`${id}_a.jpg`);
  const frameB = workspace.file(`${id}_b.jpg`);
  if (isImage) {
    try {
      await extractStillJpeg(localPath, frameA, 0);
    } catch (error) {
      // 2026-11-26: say WHAT the file really is (an iPhone HEIC saved as .jpg, an HTML error page, an empty upload ...), not just "no frame"
      throw new Error(`${error instanceof Error ? error.message : String(error)} [${await sniffMedia(localPath)}]`);
    }
    await fs.copyFile(frameA, frameB).catch(() => undefined);
  } else {
    await extractStillJpeg(localPath, frameA, durationSec * 0.2);
    await extractStillJpeg(
      localPath,
      frameB,
      Math.min(durationSec * 0.65, Math.max(0.4, durationSec - 0.3)),
    );
  }

  // 2026-11-27 ROOT CAUSE of "a landscape logo filled the whole frame": probeMedia throws on every still (no duration), so photos kept the 1080x1920 default and were
  // classed as VERTICAL (full-frame) assets. The extracted frame keeps the aspect and is auto-rotated (an iPhone clip stored sideways reads upright), so its size is the
  // display orientation. Unknown size = square (not vertical: the Kinetic placement then uses a split screen, which never crops), never a guessed vertical size.
  const frameSize = await probeImageSize(frameA).catch(() => null);
  if (frameSize) {
    // the frame is scaled to 720 wide: keep the source's pixel size when it was read, in the frame's (rotated) orientation
    const sourceRead = !isImage || stillProbed;
    const frameTall = frameSize.height > frameSize.width;
    if (sourceRead && width > 0 && height > 0) {
      if (frameTall !== height > width) [width, height] = [height, width];
    } else {
      width = frameSize.width;
      height = frameSize.height;
    }
  } else if (isImage && !stillProbed) {
    width = 1080;
    height = 1080;
  }

  let solidLike: boolean | undefined;
  if (isImage) {
    try {
      solidLike = analyzeRgbSamples(await sampleStillGrid(frameA)).solid;
    } catch {
      solidLike = isSolidFixtureUrl(url) ? true : undefined; // no pixels: fall back to the filename / fixture-URL heuristic
    }
    if (solidLike) log.warn({id, url}, 'user still is solid / near-solid color; it will not be placed full-frame');
  }

  // a known asset (it answers a brief request) is described by that request: no model call
  const insight = known
    ? {description: known.description, kind: known.kind, regions: [] as AssetRegion[]}
    : await describeFrames(frameA, isImage ? frameA : frameB, {
        durationSec,
        isImage,
        width,
        height,
      });
  const kind = insight.kind || inferKind(isImage, width, height, durationSec, insight.description);
  return {
    id,
    url,
    description: insight.description || 'Creator-supplied visual',
    described: Boolean(insight.description) && !isGenericAssetDescription(insight.description),
    durationSec,
    width,
    height,
    kind,
    regions: insight.regions,
    ...(solidLike !== undefined ? {solidLike} : {}),
  };
}

function inferKind(
  isImage: boolean,
  width: number,
  height: number,
  durationSec: number,
  description: string,
): AssetKind {
  const text = description.toLowerCase();
  if (
    isImage &&
    /\b(screenshot|wikipedia|article|document|paragraph|headline|paper|tweet)\b/.test(text)
  ) {
    return 'document';
  }
  if (isImage) {
    return 'photo';
  }
  if (height > width * 1.35 && durationSec >= 0.6) {
    return 'tall';
  }
  return 'clip';
}

async function describeFrames(
  jpegA: string,
  jpegB: string,
  meta: {durationSec: number; isImage: boolean; width: number; height: number},
): Promise<{description: string; kind?: AssetKind; regions: AssetRegion[]}> {
  if (!env.GEMINI_API_KEY) {
    return {
      description: meta.isImage
        ? 'Creator-supplied still image'
        : `Creator B-roll clip (~${meta.durationSec.toFixed(1)}s)`,
      regions: [],
    };
  }

  const [a, b] = await Promise.all([fs.readFile(jpegA), fs.readFile(jpegB)]);
  const model = env.GEMINI_MODEL || 'gemini-3.6-flash';
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent` +
    `?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const body = await requestJson<GeminiResponse>(url, {
    method: 'POST',
    label: 'Gemini user asset describe',
    failureCode: 'broll_failed',
    timeoutMs: 35_000,
    retries: 1,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {mimeType: 'image/jpeg', data: a.toString('base64')},
            },
            {
              inlineData: {mimeType: 'image/jpeg', data: b.toString('base64')},
            },
            {
              text:
                `Frames from a creator-uploaded ${meta.isImage ? 'still' : `~${meta.durationSec.toFixed(1)}s clip`} (${meta.width}x${meta.height}).\n` +
                `Return ONLY JSON:\n` +
                `{"kind":"clip"|"photo"|"document"|"tall","description":"one English sentence max 28 words","regions":[{"label":"short quoted text","x":0-1,"y":0-1,"w":0-1,"h":0-1}]}\n` +
                `kind=document if it is a screenshot/article/paper with readable text.\n` +
                `kind=tall if it is a long vertical image/video meant to be scrolled.\n` +
                `regions: 0–4 important text boxes as fractions of the frame. Empty array if none.\n` +
                `No markdown.`,
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1024, // room for the thinking tokens before the answer
      },
    }),
  });

  const text = body.candidates?.[0]?.content?.parts
    ?.map(part => part.text ?? '')
    .join(' ')
    .trim();
  return parseAssetInsight(text, meta);
}

export function parseAssetInsight(
  raw: string | undefined,
  meta: {durationSec: number; isImage: boolean},
): {description: string; kind?: AssetKind; regions: AssetRegion[]} {
  const fallback = meta.isImage
    ? 'Creator-supplied still image'
    : `Creator B-roll clip (~${meta.durationSec.toFixed(1)}s)`;
  if (!raw) {
    return {description: fallback, regions: []};
  }
  const json = raw.replace(/```json|```/g, '').trim();
  const match = json.match(/\{[\s\S]*\}/);
  if (!match) {
    return {
      description: json.replace(/^["']|["']$/g, '').slice(0, 220) || fallback,
      regions: [],
    };
  }
  try {
    const record = JSON.parse(match[0]) as Record<string, unknown>;
    const kindRaw = String(record.kind ?? '').trim().toLowerCase();
    const kind: AssetKind | undefined =
      kindRaw === 'clip' || kindRaw === 'photo' || kindRaw === 'document' || kindRaw === 'tall'
        ? kindRaw
        : undefined;
    const description = String(record.description ?? '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .slice(0, 220);
    const regions = Array.isArray(record.regions)
      ? record.regions
          .map(row => parseRegion(row))
          .filter((row): row is AssetRegion => Boolean(row))
          .slice(0, 4)
      : [];
    return {description: description || fallback, kind, regions};
  } catch {
    return {description: fallback, regions: []};
  }
}

function parseRegion(raw: unknown): AssetRegion | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const x = Number(record.x);
  const y = Number(record.y);
  const w = Number(record.w ?? record.width);
  const h = Number(record.h ?? record.height);
  if (![x, y, w, h].every(Number.isFinite)) {
    return null;
  }
  return {
    label: String(record.label ?? '').trim().slice(0, 80),
    x: clamp01(x),
    y: clamp01(y),
    w: Math.min(1, Math.max(0.08, w)),
    h: Math.min(1, Math.max(0.05, h)),
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function extensionOf(url: string): string {
  const pathname = url.split('?')[0] ?? url;
  return path.extname(pathname).toLowerCase() || '.mp4';
}

export function userBrollFingerprintKey(urls: string[] | undefined): string {
  if (!urls || urls.length === 0) {
    return '';
  }
  const joined = [...urls]
    .map(u => u.trim())
    .filter(Boolean)
    .sort()
    .join('|');
  if (!joined) {
    return '';
  }
  return createHash('sha256').update(joined).digest('hex').slice(0, 24);
}

/** Simple keyword overlap so leftover clips still get placed. */
export function scoreUserBrollMatch(
  asset: UserBrollAsset,
  keyword: string,
): number {
  const hay = `${asset.description} ${asset.kind} ${asset.regions.map(r => r.label).join(' ')}`.toLowerCase();
  const words = keyword
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2);
  if (words.length === 0) {
    return 0;
  }
  let hits = 0;
  for (const word of words) {
    if (hay.includes(word)) {
      hits += 1;
    }
  }
  return hits / words.length;
}

export function matchRegionToSpeech(
  asset: UserBrollAsset,
  spoken: string,
): AssetRegion | null {
  if (asset.regions.length === 0) {
    return null;
  }
  const words = spoken
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 3);
  if (words.length === 0) {
    return asset.kind === 'document' ? asset.regions[0] ?? null : null;
  }
  let best = asset.regions[0]!;
  let bestHits = -1;
  for (const region of asset.regions) {
    const hay = region.label.toLowerCase();
    const hits = words.filter(word => hay.includes(word)).length;
    if (hits > bestHits) {
      bestHits = hits;
      best = region;
    }
  }
  return bestHits > 0 || asset.kind === 'document' ? best : null;
}

/** First bytes of a downloaded upload, as a short label for logs: heic / jpeg / png / webp / gif / html / empty / unknown(<hex>) plus the size. */
export async function sniffMedia(file: string): Promise<string> {
  try {
    const stat = await fs.stat(file);
    if (stat.size === 0) return 'empty:0B';
    const fh = await fs.open(file, 'r');
    const buf = Buffer.alloc(16);
    await fh.read(buf, 0, 16, 0);
    await fh.close();
    const ascii = buf.toString('latin1');
    const kind = ascii.slice(4, 8) === 'ftyp' ? (/heic|heix|mif1|msf1|heim|heis|hevc/.test(ascii.slice(8, 12)) ? 'heic' : `ftyp:${ascii.slice(8, 12)}`)
      : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpeg'
      : buf[0] === 0x89 && ascii.slice(1, 4) === 'PNG' ? 'png'
      : ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP' ? 'webp'
      : ascii.startsWith('GIF8') ? 'gif'
      : /^\s*<(?:!doctype|html|\?xml)/i.test(ascii) ? 'html_or_xml'
      : `unknown:${buf.subarray(0, 8).toString('hex')}`;
    return `${kind}:${stat.size}B`;
  } catch {
    return 'unreadable';
  }
}
