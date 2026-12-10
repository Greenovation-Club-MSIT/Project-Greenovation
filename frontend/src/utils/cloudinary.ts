import manifestData from '../data/cloudinary-manifest.json';

export interface ManifestAsset {
  publicId: string;
  version?: number;
  hash?: string;
}

export interface CloudinaryManifest {
  cloudName: string;
  assets: Record<string, ManifestAsset>;
}

const manifest = manifestData as CloudinaryManifest;

export interface CloudinaryTransformOptions {
  maxWidth?: number;
  quality?: 'auto:best' | 'auto:good' | 'auto';
}

let cloudinaryEnabledState = true;
let configInitStarted = false;
const listeners = new Set<(enabled: boolean) => void>();

export function isCloudinaryEnabled(): boolean {
  return cloudinaryEnabledState;
}

export function setCloudinaryEnabled(enabled: boolean): void {
  if (cloudinaryEnabledState === enabled) return;
  cloudinaryEnabledState = enabled;
  listeners.forEach((cb) => cb(enabled));
}

export function subscribeCloudinaryConfig(cb: (enabled: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * Loads the runtime `cloudinaryEnabled` flag from the backend API (if reachable)
 * or `/data/site_config.json`, falling back to `true` by default.
 */
export async function initCloudinaryConfig(): Promise<void> {
  if (configInitStarted) return;
  configInitStarted = true;

  const backendBase = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
  const statusUrl = `${backendBase}/api/cloudinary-status`;

  try {
    const res = await fetch(statusUrl, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (typeof data?.cloudinaryEnabled === 'boolean') {
        setCloudinaryEnabled(data.cloudinaryEnabled);
        return;
      }
    }
  } catch {
    // Backend may not be running in standalone static hosting
  }

  try {
    const res = await fetch('/data/site_config.json', { cache: 'no-store' });
    if (res.ok) {
      const cfg = await res.json();
      if (typeof cfg?.cloudinaryEnabled === 'boolean') {
        setCloudinaryEnabled(cfg.cloudinaryEnabled);
      }
    }
  } catch {
    // Keep default enabled state
  }
}

/**
 * Normalizes a local public image path so relative paths (e.g. "images/members/...")
 * always resolve from root ("/images/members/..."), regardless of active route.
 */
export function normalizeLocalImagePath(src?: string): string {
  if (!src) return '';
  if (/^(https?:)?\/\//i.test(src) || src.startsWith('data:') || src.startsWith('blob:')) {
    return src;
  }
  return src.startsWith('/') ? src : `/${src}`;
}

/**
 * Resolves a local image path to its optimized Cloudinary AVIF CDN URL when enabled,
 * configured, and present in the sync manifest; returns null otherwise so callers fall back locally.
 */
export function getCloudinaryUrl(
  src?: string,
  options: CloudinaryTransformOptions = {}
): string | null {
  if (!cloudinaryEnabledState) return null;

  const normalized = normalizeLocalImagePath(src);
  if (
    !normalized ||
    /^(https?:)?\/\//i.test(normalized) ||
    normalized.startsWith('data:') ||
    normalized.startsWith('blob:')
  ) {
    return null;
  }

  const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || manifest.cloudName;
  if (!cloudName) return null;

  const entry = manifest.assets?.[normalized];
  if (!entry?.publicId) return null;

  const transforms = [
    'f_avif',
    `q_${options.quality || 'auto:best'}`,
    options.maxWidth ? `c_limit,w_${options.maxWidth}` : null,
  ]
    .filter(Boolean)
    .join(',');

  const versionSegment = entry.version ? `v${entry.version}/` : '';
  return `https://res.cloudinary.com/${cloudName}/image/upload/${transforms}/${versionSegment}${entry.publicId}`;
}
