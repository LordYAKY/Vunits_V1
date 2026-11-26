import { Assets } from 'pixi.js';

const PAK_MAGIC = [0x89, 0x56, 0x50, 0x01];
const KEY_WORDS = [0x6b2f91d3, 0x9e3779b9, 0x243f6a88, 0xb7e15162];

export interface PakCatalogEntry {
  id: string;
  name: string;
  pakUrl: string;
  mobilePakUrl?: string;
  iconUrl: string;
  expressions: Array<{ id: string }>;
}

export interface PakCatalog {
  v: number;
  generatedAt?: string;
  models: PakCatalogEntry[];
  agencyArt?: string[];
}

interface PakArchiveFileDesc {
  p: string;
  m: string;
  o: number;
  l: number;
  t?: number;
}

function unshuffle4Delta(src: Uint8Array): Uint8Array {
  const n = src.length;
  const n4 = n & ~3;
  const count = n4 >>> 2;
  const out = new Uint8Array(n);
  let acc = 0;
  let r = 0;
  for (let lane = 0; lane < 4; lane++) {
    for (let i = 0; i < count; i++) {
      acc = (acc + src[r++]) & 0xff;
      out[(i << 2) + lane] = acc;
    }
  }
  for (let i = n4; i < n; i++) {
    acc = (acc + src[r++]) & 0xff;
    out[i] = acc;
  }
  return out;
}

interface PakArchiveHeader {
  v: number;
  model3: string;
  files: PakArchiveFileDesc[];
}

interface ActivePakEntry {
  bytes: Uint8Array;
  mime: string;
}

export interface MountedPakModel {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  settings: any;
  model3Json: {
    FileReferences?: {
      Textures?: string[];
      Expressions?: Array<{ Name: string; File: string }>;
    };
  };
  primaryTexBlobUrl: string;
  readJson: <T = unknown>(relPath: string) => T | null;
  releaseHeavyBuffers: () => void;
  cleanup: () => void;
}

const activePaks = new Map<string, Map<string, ActivePakEntry>>();
const prefetchedPakBuffers = new Map<string, Promise<ArrayBuffer>>();
let nextScopeSeq = 0;
let middlewareInstalled = false;

export function prefetchPakBuffer(pakUrl: string): void {
  if (!pakUrl || prefetchedPakBuffers.has(pakUrl)) return;
  const p = fetch(pakUrl)
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to fetch packed rig (${res.status})`);
      return res.arrayBuffer();
    })
    .catch((err) => {
      prefetchedPakBuffers.delete(pakUrl);
      throw err;
    });
  // Prevent unhandled rejection warning if prefetch finishes before mountPakForSlot consumes it
  p.catch(() => undefined);
  prefetchedPakBuffers.set(pakUrl, p);
}

function rotl32(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

function normRelPath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function applyPakCipher(data: Uint8Array, nonce: Uint8Array): Uint8Array {
  const dv = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
  let s0 = (KEY_WORDS[0] ^ dv.getUint32(0, true)) >>> 0;
  let s1 = (KEY_WORDS[1] ^ dv.getUint32(4, true)) >>> 0;
  let s2 = (KEY_WORDS[2] ^ dv.getUint32(8, true)) >>> 0;
  let s3 = (KEY_WORDS[3] ^ dv.getUint32(12, true)) >>> 0;
  if ((s0 | s1 | s2 | s3) === 0) s0 = 0x9e3779b9;

  const nextWord = (): number => {
    const res = Math.imul(rotl32(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;
    s2 = (s2 ^ t) >>> 0;
    s3 = rotl32(s3, 11);
    return res;
  };

  for (let r = 0; r < 8; r++) nextWord();

  const out = new Uint8Array(data.length);
  let i = 0;
  const len4 = data.length & ~3;
  for (; i < len4; i += 4) {
    const k = nextWord();
    out[i] = data[i] ^ (k & 0xff);
    out[i + 1] = data[i + 1] ^ ((k >>> 8) & 0xff);
    out[i + 2] = data[i + 2] ^ ((k >>> 16) & 0xff);
    out[i + 3] = data[i + 3] ^ ((k >>> 24) & 0xff);
  }
  if (i < data.length) {
    let k = nextWord();
    for (; i < data.length; i++) {
      out[i] = data[i] ^ (k & 0xff);
      k >>>= 8;
    }
  }
  return out;
}

export async function decodePakEnvelope(buffer: ArrayBuffer): Promise<Uint8Array> {
  const bytes = new Uint8Array(buffer);
  if (
    bytes.length < 24 ||
    bytes[0] !== PAK_MAGIC[0] ||
    bytes[1] !== PAK_MAGIC[1] ||
    bytes[2] !== PAK_MAGIC[2] ||
    bytes[3] !== PAK_MAGIC[3]
  ) {
    throw new Error('Invalid rig bundle header');
  }

  const nonce = bytes.subarray(4, 20);
  const cipher = bytes.subarray(20);
  const gzBytes = applyPakCipher(cipher, nonce);

  if (typeof DecompressionStream !== 'function') {
    throw new Error('Browser lacks DecompressionStream gzip support');
  }

  const ds = new DecompressionStream('gzip');
  const blobPart = new Uint8Array(gzBytes.buffer, gzBytes.byteOffset, gzBytes.byteLength) as unknown as BlobPart;
  const plainBuf = await new Response(new Blob([blobPart]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(plainBuf);
}

export async function fetchPakCatalog(url = '/paks/catalog.pak'): Promise<PakCatalog | null> {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const plain = await decodePakEnvelope(await res.arrayBuffer());
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as PakCatalog;
    return parsed && Array.isArray(parsed.models) ? parsed : null;
  } catch {
    return null;
  }
}

function resolvePakEntry(pakUri: string): ActivePakEntry | null {
  const rest = pakUri.slice('pak://'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) return null;
  const scopeId = rest.slice(0, slashIdx);
  const relPath = normRelPath(rest.slice(slashIdx + 1));
  const files = activePaks.get(scopeId);
  if (!files) return null;
  return files.get(relPath) ?? files.get(relPath.toLowerCase()) ?? null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function registerLive2DPakMiddleware(cubismPkg: any): void {
  if (middlewareInstalled) return;
  const loader = cubismPkg?.Live2DLoader;
  if (!loader || !Array.isArray(loader.middlewares)) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pakMiddleware = async (context: any, next: () => Promise<void>) => {
    const resolved = context.settings ? context.settings.resolveURL(context.url) : context.url;
    if (typeof resolved === 'string' && resolved.startsWith('pak://')) {
      const entry = resolvePakEntry(resolved);
      if (!entry) {
        throw new Error(`Missing packed rig entry: ${resolved}`);
      }
      if (context.type === 'json') {
        context.result = JSON.parse(new TextDecoder().decode(entry.bytes));
      } else if (context.type === 'text') {
        context.result = new TextDecoder().decode(entry.bytes);
      } else {
        context.result = entry.bytes.buffer.slice(
          entry.bytes.byteOffset,
          entry.bytes.byteOffset + entry.bytes.byteLength
        );
      }
      return;
    }
    return next();
  };

  loader.middlewares.unshift(pakMiddleware);
  middlewareInstalled = true;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function mountPakForSlot(pakUrl: string, cubismPkg: any): Promise<MountedPakModel> {
  registerLive2DPakMiddleware(cubismPkg);

  let rawBuf: ArrayBuffer;
  const prefetched = prefetchedPakBuffers.get(pakUrl);
  if (prefetched) {
    prefetchedPakBuffers.delete(pakUrl);
    rawBuf = await prefetched;
  } else {
    const res = await fetch(pakUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch packed rig (${res.status})`);
    }
    rawBuf = await res.arrayBuffer();
  }
  const plain = await decodePakEnvelope(rawBuf);
  if (plain.byteLength < 8) {
    throw new Error('Corrupt rig archive');
  }

  const dv = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
  const headerLen = dv.getUint32(0, true);
  if (headerLen <= 0 || 4 + headerLen > plain.byteLength) {
    throw new Error('Corrupt rig archive manifest');
  }

  const headerText = new TextDecoder().decode(plain.subarray(4, 4 + headerLen));
  const header = JSON.parse(headerText) as PakArchiveHeader;
  const dataStart = 4 + headerLen;

  const scopeId = `s${++nextScopeSeq}`;
  const fileMap = new Map<string, ActivePakEntry>();
  for (const desc of header.files) {
    const start = dataStart + desc.o;
    const rawSlice = plain.subarray(start, start + desc.l);
    const bytes = desc.t === 1 ? unshuffle4Delta(rawSlice) : rawSlice;
    const norm = normRelPath(desc.p);
    const entry: ActivePakEntry = { bytes, mime: desc.m };
    fileMap.set(norm, entry);
    fileMap.set(norm.toLowerCase(), entry);
  }
  activePaks.set(scopeId, fileMap);

  const model3Norm = normRelPath(header.model3);
  const model3Entry = fileMap.get(model3Norm) ?? fileMap.get(model3Norm.toLowerCase());
  if (!model3Entry) {
    activePaks.delete(scopeId);
    throw new Error('Packed rig missing model descriptor');
  }

  const model3Json = JSON.parse(new TextDecoder().decode(model3Entry.bytes));
  model3Json.url = `pak://${scopeId}/${model3Norm}`;

  const createdBlobUrls = new Map<string, string>();
  const getOrCreateBlobUrl = (normPath: string, entry: ActivePakEntry): string => {
    const existing = createdBlobUrls.get(normPath);
    if (existing) return existing;
    const part = new Uint8Array(entry.bytes.buffer, entry.bytes.byteOffset, entry.bytes.byteLength) as unknown as BlobPart;
    const url = URL.createObjectURL(new Blob([part], { type: entry.mime }));
    createdBlobUrls.set(normPath, url);
    return url;
  };

  const settings = new cubismPkg.CubismModelSettings(model3Json);
  settings.resolveURL = (rawPath: string): string => {
    const norm = normRelPath(rawPath);
    const entry = fileMap.get(norm) ?? fileMap.get(norm.toLowerCase());
    if (entry && entry.mime.startsWith('image/')) {
      return getOrCreateBlobUrl(norm.toLowerCase(), entry);
    }
    return `pak://${scopeId}/${norm}`;
  };

  let primaryTexBlobUrl = '';
  const firstTex = model3Json.FileReferences?.Textures?.[0];
  if (typeof firstTex === 'string') {
    const firstNorm = normRelPath(firstTex);
    const texEntry = fileMap.get(firstNorm) ?? fileMap.get(firstNorm.toLowerCase());
    if (texEntry) {
      primaryTexBlobUrl = getOrCreateBlobUrl(firstNorm.toLowerCase(), texEntry);
    }
  }

  const readJson = <T = unknown>(relPath: string): T | null => {
    const norm = normRelPath(relPath);
    const entry = fileMap.get(norm) ?? fileMap.get(norm.toLowerCase());
    if (!entry) return null;
    try {
      return JSON.parse(new TextDecoder().decode(entry.bytes)) as T;
    } catch {
      return null;
    }
  };

  let heavyReleased = false;
  const releaseHeavyBuffers = () => {
    if (heavyReleased) return;
    heavyReleased = true;
    // Keep only tiny .motion3.json / audio buffers needed lazily after initial mount;
    // copy them into tiny standalone buffers so the big decompressed rig ArrayBuffer can be GC'd!
    const retained = new Map<string, ActivePakEntry>();
    for (const [key, entry] of fileMap.entries()) {
      if (/\.motion3\.json$/i.test(key) || entry.mime.startsWith('audio/')) {
        const copy = new Uint8Array(entry.bytes.length);
        copy.set(entry.bytes);
        retained.set(key, { bytes: copy, mime: entry.mime });
      }
    }
    fileMap.clear();
    if (retained.size > 0) {
      activePaks.set(scopeId, retained);
    } else {
      activePaks.delete(scopeId);
    }
  };

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    activePaks.delete(scopeId);
    fileMap.clear();
    for (const blobUrl of createdBlobUrls.values()) {
      void Assets.unload(blobUrl).catch(() => undefined);
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // Ignore already-revoked URL
      }
    }
    createdBlobUrls.clear();
  };

  return {
    settings,
    model3Json,
    primaryTexBlobUrl,
    readJson,
    releaseHeavyBuffers,
    cleanup
  };
}
