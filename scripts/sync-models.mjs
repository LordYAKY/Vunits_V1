import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { packAllModels } from './pack-models.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const MANIFEST_PATH = path.join(PUBLIC_DIR, 'models-manifest.json');

const SKIP_DIRS = new Set(['assets', 'audio', 'fonts', 'videos']);
const IMG_EXT_RE = /\.(png|jpe?g|webp)$/i;
const RASTER_EXT_RE = /\.(png|jpe?g)$/i;

export function toPosix(p) {
  return p.split(path.sep).join('/');
}

export function encodePublicUrl(relPosix) {
  return (
    '/' +
    relPosix
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/')
  );
}

let atomicSeq = 0;

/** Atomically writes JSON to disk with Windows file-lock retry and fallback. */
export function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify(data, null, 2) + '\n';
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicSeq}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
    }
  }

  try {
    if (lastErr && (lastErr.code === 'EPERM' || lastErr.code === 'EBUSY' || lastErr.code === 'EACCES')) {
      fs.writeFileSync(filePath, payload, 'utf8');
      return;
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup race on temporary file
    }
  }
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

/** Returns true when a folder contains at least one .model3.json file (depth 0..2). */
export function hasLive2DModel(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  return walkFiles(dir, 2).some((f) => /\.model3\.json$/i.test(f));
}

function findFolderIcon(modelDir) {
  const entries = fs.readdirSync(modelDir, { withFileTypes: true });
  const preferred = entries.find(
    (e) => e.isFile() && /^icon\.(webp|png|jpe?g)$/i.test(e.name)
  );
  if (preferred) return path.join(modelDir, preferred.name);
  const alt = entries.find(
    (e) => e.isFile() && /^(avatar|thumb|portrait|preview)\.(webp|png|jpe?g)$/i.test(e.name)
  );
  if (alt) return path.join(modelDir, alt.name);
  // Check VTube Studio metadata (*.vtube.json -> FileReferences.Icon)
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
  // Fallback: single standalone root-level preview image (excluding raw texture atlases)
  const rootImg = entries.find(
    (e) => e.isFile() && IMG_EXT_RE.test(e.name) && !/^texture_/i.test(e.name)
  );
  return rootImg ? path.join(modelDir, rootImg.name) : null;
}

function normalizeModel3Paths(modelJson) {
  let dirty = false;
  const fr = modelJson.FileReferences;
  if (!fr || typeof fr !== 'object') return false;

  const fixStr = (val) => {
    if (typeof val !== 'string') return val;
    const fixed = val.replace(/\\/g, '/');
    if (fixed !== val) dirty = true;
    return fixed;
  };

  if (fr.Moc) fr.Moc = fixStr(fr.Moc);
  if (fr.Physics) fr.Physics = fixStr(fr.Physics);
  if (fr.DisplayInfo) fr.DisplayInfo = fixStr(fr.DisplayInfo);
  if (fr.Pose) fr.Pose = fixStr(fr.Pose);

  if (Array.isArray(fr.Textures)) {
    fr.Textures = fr.Textures.map(fixStr);
  }
  if (Array.isArray(fr.Expressions)) {
    for (const exp of fr.Expressions) {
      if (exp && exp.File) exp.File = fixStr(exp.File);
    }
  }
  if (fr.Motions && typeof fr.Motions === 'object') {
    for (const group of Object.values(fr.Motions)) {
      if (!Array.isArray(group)) continue;
      for (const m of group) {
        if (m && m.File) m.File = fixStr(m.File);
      }
    }
  }
  return dirty;
}

function discoverExpressions(modelDir, modelJson) {
  const byFile = new Map();
  const fr = modelJson.FileReferences ?? {};

  if (Array.isArray(fr.Expressions)) {
    for (const item of fr.Expressions) {
      if (!item || !item.File) continue;
      const rel = item.File.replace(/\\/g, '/').replace(/^\.\//, '');
      const full = path.join(modelDir, rel);
      if (!fs.existsSync(full)) continue;
      const id = (item.Name || path.basename(rel)).replace(/\.exp3\.json$/i, '').trim();
      byFile.set(rel.toLowerCase(), { id, file: rel });
    }
  }

  for (const full of walkFiles(modelDir, 3)) {
    if (!/\.exp3\.json$/i.test(full)) continue;
    const rel = toPosix(path.relative(modelDir, full));
    const key = rel.toLowerCase();
    if (!byFile.has(key)) {
      const id = path.basename(rel).replace(/\.exp3\.json$/i, '').trim();
      byFile.set(key, { id, file: rel });
    }
  }

  return Array.from(byFile.values()).sort((a, b) => a.id.localeCompare(b.id));
}

export async function scanModels({ writeManifest = true, rootDir = ROOT_DIR } = {}) {
  const pubDir = path.join(rootDir, 'public');
  const manifestFile = path.join(pubDir, 'models-manifest.json');
  const discovered = findModelDirs(pubDir, 2);
  const models = [];

  for (const item of discovered) {
    const folderRel = toPosix(path.relative(pubDir, item.dir));
    const model3Rel = toPosix(path.relative(pubDir, item.model3File));
    const folderName = path.basename(item.dir);
    const id = folderRel
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-+|-+$/g, '') || folderName;

    const warnings = [];
    let modelJson = {};
    try {
      modelJson = readJsonSafe(item.model3File);
    } catch (err) {
      warnings.push(`Invalid model3.json: ${err.message}`);
    }

    const fr = modelJson.FileReferences ?? {};
    const mocRel = typeof fr.Moc === 'string' ? fr.Moc.replace(/\\/g, '/') : '';
    const mocFull = mocRel ? path.join(item.dir, mocRel) : '';
    const mocExists = Boolean(mocFull && fs.existsSync(mocFull));
    if (!mocExists) warnings.push(`Missing .moc3 file (${mocRel || 'unset'})`);

    const textures = Array.isArray(fr.Textures) ? fr.Textures : [];
    let missingTextures = 0;
    let uncompressedTextures = 0;
    let oversizedTextures = 0;
    let totalBytes = mocExists ? fs.statSync(mocFull).size : 0;

    for (const rawTex of textures) {
      const texRel = String(rawTex).replace(/\\/g, '/');
      const texFull = path.join(item.dir, texRel);
      if (!fs.existsSync(texFull)) {
        missingTextures++;
        warnings.push(`Missing texture: ${texRel}`);
        continue;
      }
      totalBytes += fs.statSync(texFull).size;
      if (RASTER_EXT_RE.test(texRel)) uncompressedTextures++;
      try {
        const meta = await sharp(texFull).metadata();
        if ((meta.width || 0) > 2048 || (meta.height || 0) > 2048) {
          oversizedTextures++;
        }
      } catch {
        warnings.push(`Unreadable texture: ${texRel}`);
      }
    }

    const iconFull = findFolderIcon(item.dir);
    const iconRel = iconFull ? toPosix(path.relative(pubDir, iconFull)) : '';
    if (iconFull && RASTER_EXT_RE.test(iconFull)) uncompressedTextures++;

    const expressions = discoverExpressions(item.dir, modelJson);
    const needsCompression = uncompressedTextures > 0 || oversizedTextures > 0;
    if (needsCompression) {
      warnings.push(
        `${uncompressedTextures} PNG/JPG + ${oversizedTextures} oversized (>2048px) textures can be compressed`
      );
    }

    models.push({
      id,
      name: folderName,
      folder: folderRel,
      modelUrl: encodePublicUrl(model3Rel),
      iconUrl: iconRel ? encodePublicUrl(iconRel) : '',
      expressions,
      health: {
        ok: mocExists && missingTextures === 0,
        mocExists,
        missingTextures,
        uncompressedTextures,
        oversizedTextures,
        needsCompression,
        sizeMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
        warnings
      }
    });
  }

  models.sort((a, b) => a.name.localeCompare(b.name));

  if (writeManifest) {
    const manifestPayload = {
      generatedAt: new Date().toISOString(),
      models: models.map(({ health: _h, ...pub }) => pub)
    };
    atomicWriteJson(manifestFile, manifestPayload);
  }

  return models;
}

export async function compressAndSyncModels({ rootDir = ROOT_DIR } = {}) {
  const pubDir = path.join(rootDir, 'public');
  const discovered = findModelDirs(pubDir, 2);
  let bytesBefore = 0;
  let bytesAfter = 0;
  let filesOptimized = 0;
  const details = [];

  for (const item of discovered) {
    const folderName = path.basename(item.dir);
    let modelJson;
    try {
      modelJson = readJsonSafe(item.model3File);
    } catch {
      details.push({ folder: folderName, status: 'skipped (invalid JSON)' });
      continue;
    }

    let jsonChanged = normalizeModel3Paths(modelJson);
    const fr = modelJson.FileReferences ?? {};

    if (Array.isArray(fr.Textures)) {
      const nextTextures = [];
      for (const rawTex of fr.Textures) {
        const texRel = String(rawTex).replace(/\\/g, '/');
        const texFull = path.join(item.dir, texRel);
        if (!fs.existsSync(texFull)) {
          nextTextures.push(texRel);
          continue;
        }

        const beforeSize = fs.statSync(texFull).size;
        bytesBefore += beforeSize;

        if (!IMG_EXT_RE.test(texFull)) {
          bytesAfter += beforeSize;
          nextTextures.push(texRel);
          continue;
        }

        const meta = await sharp(texFull).metadata();
        const isWebp = /\.webp$/i.test(texFull);
        const isTooBig = (meta.width || 0) > 2048 || (meta.height || 0) > 2048;

        if (isWebp && !isTooBig) {
          bytesAfter += beforeSize;
          nextTextures.push(texRel);
          continue;
        }

        const targetRel = texRel.replace(/\.(png|jpe?g|webp)$/i, '.webp');
        const targetFull = path.join(item.dir, targetRel);
        const tmpOut = `${targetFull}.${process.pid}.tmp.webp`;

        await sharp(texFull)
          .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 86, effort: 4 })
          .toFile(tmpOut);

        fs.renameSync(tmpOut, targetFull);
        const afterSize = fs.statSync(targetFull).size;
        bytesAfter += afterSize;
        filesOptimized++;

        if (path.resolve(texFull) !== path.resolve(targetFull) && fs.existsSync(texFull)) {
          fs.unlinkSync(texFull);
        }
        if (targetRel !== texRel) jsonChanged = true;
        nextTextures.push(targetRel);
      }
      fr.Textures = nextTextures;
    }

    // Optimize folder icon -> icon.webp (512px)
    const iconFull = findFolderIcon(item.dir);
    if (iconFull) {
      const targetIcon = path.join(item.dir, 'icon.webp');
      const beforeSize = fs.statSync(iconFull).size;
      const meta = await sharp(iconFull).metadata();
      const needsIconOpt =
        path.resolve(iconFull) !== path.resolve(targetIcon) ||
        (meta.width || 0) > 512 ||
        (meta.height || 0) > 512;

      if (needsIconOpt) {
        bytesBefore += beforeSize;
        const tmpIcon = `${targetIcon}.${process.pid}.tmp.webp`;
        await sharp(iconFull)
          .resize(512, 512, { fit: 'cover' })
          .webp({ quality: 88, effort: 4 })
          .toFile(tmpIcon);
        fs.renameSync(tmpIcon, targetIcon);
        bytesAfter += fs.statSync(targetIcon).size;
        filesOptimized++;
        if (path.resolve(iconFull) !== path.resolve(targetIcon) && fs.existsSync(iconFull)) {
          fs.unlinkSync(iconFull);
        }
      }
    }

    // Also sync loose .exp3.json files into FileReferences.Expressions cleanly
    const allExps = discoverExpressions(item.dir, modelJson);
    if (allExps.length > 0 && (!Array.isArray(fr.Expressions) || fr.Expressions.length < allExps.length)) {
      fr.Expressions = allExps.map((e) => ({ Name: e.id, File: e.file }));
      jsonChanged = true;
    }

    if (jsonChanged) {
      atomicWriteJson(item.model3File, modelJson);
    }
    details.push({ folder: folderName, status: 'optimized' });
  }

  const models = await scanModels({ writeManifest: true, rootDir });
  const packSummary = await packAllModels({ rootDir });
  const savedMB = Number(Math.max(0, (bytesBefore - bytesAfter) / (1024 * 1024)).toFixed(2));
  return { models, filesOptimized, savedMB, details, packSummary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  compressAndSyncModels()
    .then((res) => {
      console.log(
        `[sync-models] Synced ${res.models.length} models, optimized ${res.filesOptimized} files, saved ${res.savedMB} MB | packed ${res.packSummary.pakMB} MB (${res.packSummary.rawMB} MB raw).`
      );
    })
    .catch((err) => {
      console.error('[sync-models] Error:', err);
      process.exit(1);
    });
}
