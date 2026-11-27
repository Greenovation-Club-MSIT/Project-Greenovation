import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'frontend', 'public');
const IMAGE_DIRS = ['images', 'assets'];
const MANIFEST_PATH = path.join(ROOT_DIR, 'frontend', 'src', 'data', 'cloudinary-manifest.json');
const ALLOWED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif', '.svg']);

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env.cloudinary'));
loadEnvFile(path.join(ROOT_DIR, '.env'));
loadEnvFile(path.join(ROOT_DIR, 'frontend', '.env'));

const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME;
const API_KEY = process.env.CLOUDINARY_API_KEY;
const API_SECRET = process.env.CLOUDINARY_API_SECRET;
const UPLOAD_PREFIX = process.env.CLOUDINARY_FOLDER_PREFIX || 'gcmsit';

if (!CLOUD_NAME || !API_KEY || !API_SECRET) {
  console.error('Missing Cloudinary credentials.');
  console.error('Provide CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET via environment or .env.cloudinary.');
  process.exit(1);
}

function collectFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full));
    } else if (ALLOWED_EXTS.has(path.extname(entry.name).toLowerCase())) {
      results.push(full);
    }
  }
  return results;
}

function sha1Buffer(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function toPublicId(relWebPath) {
  const withoutLeadingSlash = relWebPath.replace(/^\/+/, '');
  const ext = path.extname(withoutLeadingSlash);
  const withoutExt = withoutLeadingSlash.slice(0, withoutLeadingSlash.length - ext.length);
  const sanitized = withoutExt
    .split('/')
    .map((seg) => seg.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, ''))
    .filter(Boolean)
    .join('/');
  return `${UPLOAD_PREFIX}/${sanitized}`;
}

function signParams(params, apiSecret) {
  const toSign = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${toSign}${apiSecret}`).digest('hex');
}

async function uploadImage(filePath, webPath, publicId, fileBuffer) {
  const timestamp = Math.floor(Date.now() / 1000);
  const signedParams = {
    invalidate: 'true',
    overwrite: 'true',
    public_id: publicId,
    timestamp: String(timestamp),
  };
  const signature = signParams(signedParams, API_SECRET);

  const form = new FormData();
  form.append('file', new Blob([fileBuffer]), path.basename(filePath));
  form.append('api_key', API_KEY);
  form.append('timestamp', String(timestamp));
  form.append('public_id', publicId);
  form.append('overwrite', 'true');
  form.append('invalidate', 'true');
  form.append('signature', signature);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`, {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Upload failed for ${webPath} (${res.status}): ${errText}`);
  }

  return res.json();
}

async function main() {
  let existing = { cloudName: CLOUD_NAME, assets: {} };
  if (fs.existsSync(MANIFEST_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        existing = {
          cloudName: parsed.cloudName || CLOUD_NAME,
          assets: parsed.assets || {},
        };
      }
    } catch {
      // Ignore malformed manifest and rebuild cleanly
    }
  }

  const allFiles = IMAGE_DIRS.flatMap((sub) => collectFiles(path.join(PUBLIC_DIR, sub)));
  console.log(`Found ${allFiles.length} local images under frontend/public/{images,assets}`);

  const nextAssets = {};
  const queue = [];

  for (const fullPath of allFiles) {
    const relFromPublic = '/' + path.relative(PUBLIC_DIR, fullPath).split(path.sep).join('/');
    const buf = fs.readFileSync(fullPath);
    const hash = sha1Buffer(buf);
    const prev = existing.assets?.[relFromPublic];
    const targetPublicId = toPublicId(relFromPublic);

    if (
      existing.cloudName === CLOUD_NAME &&
      prev &&
      prev.hash === hash &&
      prev.publicId === targetPublicId &&
      prev.version
    ) {
      nextAssets[relFromPublic] = prev;
    } else {
      queue.push({ fullPath, webPath: relFromPublic, targetPublicId, buf, hash });
    }
  }

  console.log(`Skipping ${allFiles.length - queue.length} unchanged assets; uploading ${queue.length} assets...`);

  const CONCURRENCY = 5;
  let completed = 0;

  async function worker() {
    while (queue.length > 0) {
      const item = queue.shift();
      const result = await uploadImage(item.fullPath, item.webPath, item.targetPublicId, item.buf);
      nextAssets[item.webPath] = {
        publicId: result.public_id,
        version: result.version,
        hash: item.hash,
      };
      completed += 1;
      console.log(`[${completed}] Synced ${item.webPath} -> ${result.public_id} (v${result.version})`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(queue.length, 1)) }, worker));

  const sortedAssets = Object.fromEntries(
    Object.entries(nextAssets).sort(([a], [b]) => a.localeCompare(b))
  );

  const output = {
    cloudName: CLOUD_NAME,
    assets: sortedAssets,
  };

  fs.mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`Manifest updated at ${path.relative(ROOT_DIR, MANIFEST_PATH)} (${Object.keys(sortedAssets).length} assets).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

