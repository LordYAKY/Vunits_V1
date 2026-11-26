import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

const SKIP_DIRS = new Set(['assets', 'audio', 'fonts', 'videos', 'paks']);
const PAK_MAGIC = Uint8Array.from([0x89, 0x56, 0x50, 0x01]);
const KEY_WORDS = [0x6b2f91d3, 0x9e3779b9, 0x243f6a88, 0xb7e15162];
const MOBILE_PRIMARY_ATLAS_DIM = 2048;
const MOBILE_SECONDARY_ATLAS_DIM = 1536;
const MOBILE_SECONDARY_WEBP_QUALITY = 84;
const PACK_SCHEMA_VERSION = 3;

/** Lossless 4-byte float-plane transpose + delta transform: cuts .moc3 gzip size by ~18-20%. */
function shuffle4Delta(buf) {
  const n = buf.length;
  const n4 = n & ~3;
  const count = n4 >>> 2;
  const out = Buffer.allocUnsafe(n);
  let prev = 0;
  let w = 0;
  for (let lane = 0; lane < 4; lane++) {
    for (let i = 0; i < count; i++) {
      const b = buf[(i << 2) + lane];
      out[w++] = (b - prev) & 0xff;
      prev = b;
    }
  }
  for (let i = n4; i < n; i++) {
    const b = buf[i];
    out[w++] = (b - prev) & 0xff;
    prev = b;
  }
  return out;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function normRelPath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function rotl32(x, k) {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

function applyPakCipher(data, nonce) {
  const dv = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
  let s0 = (KEY_WORDS[0] ^ dv.getUint32(0, true)) >>> 0;
  let s1 = (KEY_WORDS[1] ^ dv.getUint32(4, true)) >>> 0;
  let s2 = (KEY_WORDS[2] ^ dv.getUint32(8, true)) >>> 0;
  let s3 = (KEY_WORDS[3] ^ dv.getUint32(12, true)) >>> 0;
  if ((s0 | s1 | s2 | s3) === 0) s0 = 0x9e3779b9;

  const nextWord = () => {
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

function encodePakEnvelope(plainBytes) {
  const gz = zlib.gzipSync(plainBytes, { level: 9 });
  const nonce = crypto.randomBytes(16);
  const cipher = applyPakCipher(gz, nonce);
  const out = Buffer.allocUnsafe(PAK_MAGIC.length + nonce.length + cipher.length);
  out.set(PAK_MAGIC, 0);
  out.set(nonce, PAK_MAGIC.length);
  out.set(cipher, PAK_MAGIC.length + nonce.length);
  return out;
}

function readJsonSafe(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function walkFiles(dir, maxDepth = 4, depth = 0, out = []) {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, maxDepth, depth + 1, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function findModelDirs(baseDir, maxDepth = 2, depth = 0, found = []) {
  if (depth > maxDepth || !fs.existsSync(baseDir)) return found;
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  const m3 = entries.find((e) => e.isFile() && /\.model3\.json$/i.test(e.name));
  if (m3 && depth > 0) {
    found.push({ dir: baseDir, model3File: path.join(baseDir, m3.name), depth });
    return found;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (depth === 0 && SKIP_DIRS.has(e.name.toLowerCase())) continue;
    findModelDirs(path.join(baseDir, e.name), maxDepth, depth + 1, found);
  }
  if (depth === 0) {
    // Deduplicate nested copies (e.g. legacy public/models/Zombie vs public/Zombie), preferring shallowest folder
    found.sort((a, b) => a.depth - b.depth);
    const seen = new Set();
    return found.filter((item) => {
      const key = `${path.basename(item.dir).toLowerCase()}|${path.basename(item.model3File).toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return found;
}

function findFolderIcon(modelDir) {
  const entries = fs.readdirSync(modelDir, { withFileTypes: true });
  const preferred = entries.find((e) => e.isFile() && /^icon\.(webp|png|jpe?g)$/i.test(e.name));
  if (preferred) return path.join(modelDir, preferred.name);
  const alt = entries.find((e) => e.isFile() && /^(avatar|thumb|portrait|preview)\.(webp|png|jpe?g)$/i.test(e.name));
  if (alt) return path.join(modelDir, alt.name);
  const vtube = entries.find((e) => e.isFile() && /\.vtube\.json$/i.test(e.name));
  if (vtube) {
    try {
      const vt = readJsonSafe(path.join(modelDir, vtube.name));
      const ic = vt?.FileReferences?.Icon;
      if (typeof ic === 'string' && ic.trim()) {
        const icPath = path.join(modelDir, ic.trim());
        if (fs.existsSync(icPath) && fs.statSync(icPath).isFile()) return icPath;
      }
    } catch {
      // Ignore malformed vtube.json
    }
  }
  const rootImg = entries.find(
    (e) => e.isFile() && /\.(webp|png|jpe?g)$/i.test(e.name) && !/^texture_/i.test(e.name)
  );
  return rootImg ? path.join(modelDir, rootImg.name) : null;
}

function modelIdFromFolderRel(folderRel, folderName) {
  return (
    folderRel
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-+|-+$/g, '') || folderName
  );
}

function slugForModelId(id) {
  const hash = crypto.createHash('sha256').update(`vtpk:${id}`).digest('hex').slice(0, 10);
  return `m_${hash}`;
}

function guessMime(relPath) {
  const low = relPath.toLowerCase();
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

function buildArchivePayload(model3Rel, fileEntries) {
  const manifestFiles = [];
  let offset = 0;
  for (const f of fileEntries) {
    const desc = {
      p: f.path,
      m: f.mime,
      o: offset,
      l: f.bytes.length
    };
    if (f.transform) desc.t = f.transform;
    manifestFiles.push(desc);
    offset += f.bytes.length;
  }

  const headerBuf = Buffer.from(
    JSON.stringify({
      v: PACK_SCHEMA_VERSION,
      model3: model3Rel,
      files: manifestFiles
    }),
    'utf8'
  );

  const payload = Buffer.allocUnsafe(4 + headerBuf.length + offset);
  payload.writeUInt32LE(headerBuf.length, 0);
  headerBuf.copy(payload, 4);

  let writePos = 4 + headerBuf.length;
  for (const f of fileEntries) {
    f.bytes.copy(payload, writePos);
    writePos += f.bytes.length;
  }
  return payload;
}

function collectModelFiles(modelDir, model3File) {
  const modelJson = readJsonSafe(model3File);
  const fr = modelJson.FileReferences ?? {};
  const model3Rel = normRelPath(path.relative(modelDir, model3File));

  const seenPaths = new Set();
  const nonTextureFiles = [];
  const textureFiles = [];

  const addFileIfPresent = (rawRel, isTexture = false) => {
    const rel = normRelPath(rawRel);
    if (!rel) return null;
    const key = rel.toLowerCase();
    const full = path.join(modelDir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
    if (!seenPaths.has(key)) {
      seenPaths.add(key);
      const item = { rel, full, mime: guessMime(rel) };
      if (isTexture) textureFiles.push(item);
      else nonTextureFiles.push(item);
    }
    return rel;
  };

  if (typeof fr.Moc === 'string') {
    fr.Moc = addFileIfPresent(fr.Moc, false) || normRelPath(fr.Moc);
  }
  if (typeof fr.Physics === 'string') {
    const ok = addFileIfPresent(fr.Physics, false);
    if (ok) fr.Physics = ok;
    else delete fr.Physics;
  }
  if (typeof fr.Pose === 'string') {
    const ok = addFileIfPresent(fr.Pose, false);
    if (ok) fr.Pose = ok;
    else delete fr.Pose;
  }
  // Strip editor-only DisplayInfo (.cdi3.json) from packed runtime rig
  delete fr.DisplayInfo;

  if (Array.isArray(fr.Textures)) {
    fr.Textures = fr.Textures.map((t) => addFileIfPresent(t, true)).filter(Boolean);
  }

  if (fr.Motions && typeof fr.Motions === 'object') {
    const cleanMotions = {};
    for (const [group, list] of Object.entries(fr.Motions)) {
      if (!Array.isArray(list)) continue;
      const valid = [];
      for (const m of list) {
        if (!m || !m.File) continue;
        const ok = addFileIfPresent(m.File, false);
        if (ok) {
          const cloned = { ...m, File: ok };
          if (cloned.Sound) {
            const soundOk = addFileIfPresent(cloned.Sound, false);
            if (soundOk) cloned.Sound = soundOk;
            else delete cloned.Sound;
          }
          valid.push(cloned);
        }
      }
      if (valid.length > 0) cleanMotions[group] = valid;
    }
    fr.Motions = cleanMotions;
  }

  // Merge configured + discovered .exp3.json expressions
  const expByPath = new Map();
  if (Array.isArray(fr.Expressions)) {
    for (const item of fr.Expressions) {
      if (!item || !item.File) continue;
      const ok = addFileIfPresent(item.File, false);
      if (!ok) continue;
      const id = (item.Name || path.basename(ok)).replace(/\.exp3\.json$/i, '').trim();
      expByPath.set(ok.toLowerCase(), { id, file: ok });
    }
  }
  for (const full of walkFiles(modelDir, 3)) {
    if (!/\.exp3\.json$/i.test(full)) continue;
    const rel = normRelPath(toPosix(path.relative(modelDir, full)));
    if (!expByPath.has(rel.toLowerCase())) {
      const ok = addFileIfPresent(rel, false);
      if (ok) {
        const id = path.basename(ok).replace(/\.exp3\.json$/i, '').trim();
        expByPath.set(ok.toLowerCase(), { id, file: ok });
      }
    }
  }

  const expressions = Array.from(expByPath.values()).sort((a, b) => a.id.localeCompare(b.id));
  fr.Expressions = expressions.map((e) => ({ Name: e.id, File: e.file }));
  modelJson.FileReferences = fr;

  return {
    model3Rel,
    cleanedModelJson: modelJson,
    nonTextureFiles,
    textureFiles,
    expressions
  };
}

function computeModelFingerprint(model3File, iconFull, nonTextureFiles, textureFiles) {
  const hash = crypto.createHash('sha256');
  hash.update(
    `v=${PACK_SCHEMA_VERSION}:mp=${MOBILE_PRIMARY_ATLAS_DIM}:ms=${MOBILE_SECONDARY_ATLAS_DIM}:qs=${MOBILE_SECONDARY_WEBP_QUALITY}`
  );
  const all = [model3File, ...(iconFull ? [iconFull] : []), ...nonTextureFiles.map((f) => f.full), ...textureFiles.map((f) => f.full)].sort();
  for (const full of all) {
    const st = fs.statSync(full);
    hash.update(`|${path.basename(full)}:${st.size}:${Math.trunc(st.mtimeMs)}`);
  }
  return hash.digest('hex');
}

async function maybeResizeMobileTexture(fullPath, rawBytes, texIndex = 0, texCount = 1) {
  // Keep primary texture (face/eyes/main sheet) and 1-2 atlas rigs at full 2048px with zero double-lossy re-encode!
  const keepFullRes = texIndex === 0 || texCount <= 2;
  const targetDim = keepFullRes ? MOBILE_PRIMARY_ATLAS_DIM : MOBILE_SECONDARY_ATLAS_DIM;
  const targetQuality = keepFullRes ? 86 : MOBILE_SECONDARY_WEBP_QUALITY;
  try {
    const meta = await sharp(rawBytes).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    const isWebp = /\.webp$/i.test(fullPath);
    if (isWebp && w > 0 && h > 0 && w <= targetDim && h <= targetDim) {
      return rawBytes;
    }
    const out = await sharp(rawBytes)
      .resize(targetDim, targetDim, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: targetQuality, alphaQuality: 92, effort: 6, smartSubsample: true })
      .toBuffer();
    return out.length < rawBytes.length || !isWebp || w > targetDim || h > targetDim ? out : rawBytes;
  } catch {
    return rawBytes;
  }
}

export async function packAllModels({ rootDir = ROOT_DIR, ensureOnly = false } = {}) {
  const pubDir = path.join(rootDir, 'public');
  const paksDir = path.join(pubDir, 'paks');
  const cachePath = path.join(paksDir, '.build-cache.json');
  const catalogPath = path.join(paksDir, 'catalog.pak');

  fs.mkdirSync(paksDir, { recursive: true });

  let prevCache = {};
  if (fs.existsSync(cachePath)) {
    try {
      prevCache = readJsonSafe(cachePath);
    } catch {
      prevCache = {};
    }
  }

  const discovered = findModelDirs(pubDir, 2);
  const nextCache = {};
  const keepFiles = new Set(['catalog.pak', '.build-cache.json']);
  const catalogModels = [];

  let packedCount = 0;
  let reusedCount = 0;
  let rawBytesTotal = 0;
  let pakBytesTotal = 0;

  for (const item of discovered) {
    const folderRel = toPosix(path.relative(pubDir, item.dir));
    const folderName = path.basename(item.dir);
    const id = modelIdFromFolderRel(folderRel, folderName);
    const slug = slugForModelId(id);
    const desktopPakName = `${slug}.pak`;
    const mobilePakName = `${slug}_m.pak`;
    const iconName = `${slug}.webp`;

    const desktopPakFull = path.join(paksDir, desktopPakName);
    const mobilePakFull = path.join(paksDir, mobilePakName);
    const iconOutFull = path.join(paksDir, iconName);

    const iconFull = findFolderIcon(item.dir);
    const collected = collectModelFiles(item.dir, item.model3File);
    const fp = computeModelFingerprint(
      item.model3File,
      iconFull,
      collected.nonTextureFiles,
      collected.textureFiles
    );

    keepFiles.add(desktopPakName);
    keepFiles.add(mobilePakName);
    if (iconFull) keepFiles.add(iconName);

    const hasExistingOutputs =
      fs.existsSync(desktopPakFull) &&
      fs.existsSync(mobilePakFull) &&
      (!iconFull || fs.existsSync(iconOutFull));

    if (prevCache[id]?.fp === fp && hasExistingOutputs) {
      reusedCount++;
      nextCache[id] = prevCache[id];
      rawBytesTotal += prevCache[id].rawBytes || 0;
      pakBytesTotal += fs.statSync(desktopPakFull).size;
    } else {
      const model3Buf = Buffer.from(JSON.stringify(collected.cleanedModelJson), 'utf8');
      const baseEntries = [
        { path: collected.model3Rel, mime: 'application/json', bytes: model3Buf }
      ];

      let modelRawBytes = model3Buf.length;
      for (const f of collected.nonTextureFiles) {
        const raw = fs.readFileSync(f.full);
        modelRawBytes += raw.length;
        const isMoc3 = /\.moc3$/i.test(f.rel);
        baseEntries.push({
          path: f.rel,
          mime: f.mime,
          bytes: isMoc3 ? shuffle4Delta(raw) : raw,
          transform: isMoc3 ? 1 : 0
        });
      }

      const desktopEntries = [...baseEntries];
      const mobileEntries = [...baseEntries];
      const texCount = collected.textureFiles.length;

      for (let ti = 0; ti < collected.textureFiles.length; ti++) {
        const tf = collected.textureFiles[ti];
        const rawBuf = fs.readFileSync(tf.full);
        modelRawBytes += rawBuf.length;
        desktopEntries.push({ path: tf.rel, mime: tf.mime, bytes: rawBuf });

        const mobileBuf = await maybeResizeMobileTexture(tf.full, rawBuf, ti, texCount);
        mobileEntries.push({ path: tf.rel, mime: 'image/webp', bytes: mobileBuf });
      }

      const desktopArchive = buildArchivePayload(collected.model3Rel, desktopEntries);
      const mobileArchive = buildArchivePayload(collected.model3Rel, mobileEntries);

      const desktopPak = encodePakEnvelope(desktopArchive);
      const mobilePak = encodePakEnvelope(mobileArchive);

      fs.writeFileSync(desktopPakFull, desktopPak);
      fs.writeFileSync(mobilePakFull, mobilePak);

      if (iconFull) {
        if (/\.webp$/i.test(iconFull)) {
          fs.copyFileSync(iconFull, iconOutFull);
        } else {
          await sharp(iconFull)
            .resize(512, 512, { fit: 'cover' })
            .webp({ quality: 88, effort: 4 })
            .toFile(iconOutFull);
        }
      }

      packedCount++;
      rawBytesTotal += modelRawBytes;
      pakBytesTotal += desktopPak.length;
      nextCache[id] = { fp, rawBytes: modelRawBytes, slug };
    }

    const verTag = fp.slice(0, 8);
    catalogModels.push({
      id,
      name: folderName,
      pakUrl: `/paks/${desktopPakName}?v=${verTag}`,
      mobilePakUrl: `/paks/${mobilePakName}?v=${verTag}`,
      iconUrl: iconFull ? `/paks/${iconName}?v=${verTag}` : '',
      expressions: collected.expressions.map((e) => ({ id: e.id }))
    });
  }

  catalogModels.sort((a, b) => a.name.localeCompare(b.name));

  // Auto-discover optional Agency backdrop art (vertical/horizontal, transparent or opaque) in public/agency-art/ or public/images/
  const agencyArtUrls = [];
  const artDirs = [path.join(pubDir, 'agency-art'), path.join(pubDir, 'images')];
  const seenArtFiles = [];
  for (const dir of artDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const full of walkFiles(dir, 2)) {
      if (/\.(webp|png|jpe?g)$/i.test(full)) seenArtFiles.push(full);
    }
  }
  seenArtFiles.sort();
  let artChanged = false;
  for (const full of seenArtFiles) {
    const relKey = toPosix(path.relative(pubDir, full));
    const st = fs.statSync(full);
    const artHash = crypto.createHash('sha256').update(`art:${relKey}`).digest('hex').slice(0, 10);
    const artName = `art_${artHash}.webp`;
    const artOut = path.join(paksDir, artName);
    const artFp = `${st.size}:${Math.trunc(st.mtimeMs)}`;
    const artVer = crypto.createHash('sha256').update(artFp).digest('hex').slice(0, 8);
    keepFiles.add(artName);
    if (prevCache[`art:${artHash}`]?.fp !== artFp || !fs.existsSync(artOut)) {
      await sharp(full)
        .resize(1440, 1440, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 84, effort: 4 })
        .toFile(artOut);
      artChanged = true;
    }
    nextCache[`art:${artHash}`] = { fp: artFp };
    agencyArtUrls.push(`/paks/${artName}?v=${artVer}`);
  }

  // Remove stale .pak / .webp artifacts from deleted models or removed backdrop art
  for (const entry of fs.readdirSync(paksDir)) {
    if (!keepFiles.has(entry)) {
      fs.rmSync(path.join(paksDir, entry), { recursive: true, force: true });
    }
  }

  if (!ensureOnly || packedCount > 0 || artChanged || !fs.existsSync(catalogPath)) {
    const catalogJson = JSON.stringify({
      v: PACK_SCHEMA_VERSION,
      generatedAt: new Date().toISOString(),
      models: catalogModels,
      agencyArt: agencyArtUrls
    });
    const catalogPak = encodePakEnvelope(Buffer.from(catalogJson, 'utf8'));
    fs.writeFileSync(catalogPath, catalogPak);
    fs.writeFileSync(cachePath, JSON.stringify(nextCache, null, 2) + '\n', 'utf8');
  }

  return {
    models: catalogModels,
    packedCount,
    reusedCount,
    rawMB: Number((rawBytesTotal / (1024 * 1024)).toFixed(2)),
    pakMB: Number((pakBytesTotal / (1024 * 1024)).toFixed(2))
  };
}

export function pruneDistRawRigs({ rootDir = ROOT_DIR } = {}) {
  const pubDir = path.join(rootDir, 'public');
  const distDir = path.join(rootDir, 'dist');
  if (!fs.existsSync(distDir)) return { removedDirs: 0 };

  const discovered = findModelDirs(pubDir, 2);
  let buildCache = {};
  const cachePath = path.join(pubDir, 'paks', '.build-cache.json');
  if (fs.existsSync(cachePath)) {
    try {
      buildCache = readJsonSafe(cachePath);
    } catch {
      buildCache = {};
    }
  }
  const byId = new Map();
  const byFolderLow = new Map();
  let removedDirs = 0;

  for (const item of discovered) {
    const folderRel = toPosix(path.relative(pubDir, item.dir));
    const folderName = path.basename(item.dir);
    const id = modelIdFromFolderRel(folderRel, folderName);
    const slug = slugForModelId(id);
    const iconFull = findFolderIcon(item.dir);
    const verSuffix = buildCache[id]?.fp ? `?v=${String(buildCache[id].fp).slice(0, 8)}` : '';
    const info = {
      id,
      slug,
      pakUrl: `/paks/${slug}.pak${verSuffix}`,
      mobilePakUrl: `/paks/${slug}_m.pak${verSuffix}`,
      iconUrl: iconFull ? `/paks/${slug}.webp${verSuffix}` : ''
    };
    byId.set(id.toLowerCase(), info);
    byFolderLow.set(folderRel.toLowerCase(), info);
    byFolderLow.set(folderName.toLowerCase(), info);

    const distModelDir = path.join(distDir, folderRel);
    if (fs.existsSync(distModelDir)) {
      fs.rmSync(distModelDir, { recursive: true, force: true });
      removedDirs++;
    }
  }

  // Belt-and-suspenders recursive sweep across dist/ so NO raw .moc3 / .model3.json folder at any depth can ever ship
  const sweepRawRigDirs = (dir) => {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const hasRawRig = entries.some(
      (e) => e.isFile() && /\.(moc3|model3\.json|exp3\.json|physics3\.json|vtube\.json|cdi3\.json)$/i.test(e.name)
    );
    if (hasRawRig && path.resolve(dir) !== path.resolve(distDir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      removedDirs++;
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const low = e.name.toLowerCase();
      if (path.resolve(dir) === path.resolve(distDir) && (low === 'assets' || low === 'paks')) continue;
      const child = path.join(dir, e.name);
      sweepRawRigDirs(child);
      if (fs.existsSync(child) && fs.readdirSync(child).length === 0) {
        fs.rmdirSync(child);
      }
    }
  };
  sweepRawRigDirs(distDir);

  // Remove raw sitemap/manifests, legacy Cubism 2 script, and internal build cache from production dist
  for (const stripRel of ['models-manifest.json', 'model-path.json', 'paks/.build-cache.json', 'live2d.min.js']) {
    const target = path.join(distDir, stripRel);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
    }
  }

  // Write static host cache headers (Cloudflare Pages / Netlify): always revalidate HTML/JSON/catalog, cache hashed bundles
  const headersContent = [
    '/',
    '  Cache-Control: no-cache',
    '/index.html',
    '  Cache-Control: no-cache',
    '/site-data.json',
    '  Cache-Control: no-cache',
    '/paks/catalog.pak',
    '  Cache-Control: no-cache',
    '/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/paks/*.pak',
    '  Cache-Control: public, max-age=604800',
    '/paks/*.webp',
    '  Cache-Control: public, max-age=604800',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(distDir, '_headers'), headersContent, 'utf8');

  // Sanitize dist/site-data.json so zero raw model folder paths leak in DevTools
  const distSiteDataPath = path.join(distDir, 'site-data.json');
  if (fs.existsSync(distSiteDataPath)) {
    try {
      const data = readJsonSafe(distSiteDataPath);
      const matchInfo = (entry) => {
        if (!entry || typeof entry !== 'object') return null;
        if (entry.id && byId.has(String(entry.id).toLowerCase())) {
          return byId.get(String(entry.id).toLowerCase());
        }
        if (entry.folderMatch && byFolderLow.has(String(entry.folderMatch).toLowerCase())) {
          return byFolderLow.get(String(entry.folderMatch).toLowerCase());
        }
        if (typeof entry.modelUrl === 'string') {
          const decoded = decodeURIComponent(entry.modelUrl).toLowerCase();
          for (const [k, v] of byFolderLow.entries()) {
            if (decoded.includes(`/${k}/`)) return v;
          }
        }
        return null;
      };

      const sanitizeProfile = (prof) => {
        if (!prof || typeof prof !== 'object') return;
        const info = matchInfo(prof);
        delete prof.folderMatch;
        if (info) {
          prof.modelUrl = info.pakUrl;
          prof.pakUrl = info.pakUrl;
          prof.mobilePakUrl = info.mobilePakUrl;
          if (info.iconUrl) prof.iconUrl = info.iconUrl;
        }
      };

      if (data.agency && Array.isArray(data.agency.talents)) {
        for (const t of data.agency.talents) sanitizeProfile(t);
      }
      if (data.talent) sanitizeProfile(data.talent);

      fs.writeFileSync(distSiteDataPath, JSON.stringify(data), 'utf8');
    } catch (err) {
      console.warn('[pack-models] Failed to sanitize dist/site-data.json:', err);
    }
  }

  return { removedDirs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--prune-dist')) {
    const res = pruneDistRawRigs();
    console.log(`[pack-models] Pruned ${res.removedDirs} raw rig folder(s) & manifests from dist/.`);
  } else {
    const ensureOnly = args.has('--ensure');
    packAllModels({ ensureOnly })
      .then((res) => {
        console.log(
          `[pack-models] ${res.models.length} rig(s) ready (${res.packedCount} packed, ${res.reusedCount} cached) | ${res.rawMB} MB raw -> ${res.pakMB} MB compressed .pak.`
        );
      })
      .catch((err) => {
        console.error('[pack-models] Error:', err);
        process.exit(1);
      });
  }
}
