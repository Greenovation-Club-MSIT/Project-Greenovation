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
 * Resolves a local image path to its optimized Cloudinary CDN URL when configured
 * and present in the sync manifest; returns null otherwise so callers fall back locally.
 */
export function getCloudinaryUrl(
  src?: string,
  options: CloudinaryTransformOptions = {}
): string | null {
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
    'f_auto',
    `q_${options.quality || 'auto:best'}`,
    options.maxWidth ? `c_limit,w_${options.maxWidth}` : null,
  ]
    .filter(Boolean)
    .join(',');

  const versionSegment = entry.version ? `v${entry.version}/` : '';
  return `https://res.cloudinary.com/${cloudName}/image/upload/${transforms}/${versionSegment}${entry.publicId}`;
}

