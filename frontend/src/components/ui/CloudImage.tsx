import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import {
  getCloudinaryUrl,
  normalizeLocalImagePath,
  CloudinaryTransformOptions,
} from '../../utils/cloudinary';

export interface CloudImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  maxWidth?: number;
  cloudinaryQuality?: CloudinaryTransformOptions['quality'];
  showLoaderLabel?: boolean;
}

/**
 * Renders an image via Cloudinary CDN with automatic format and highest-quality optimization,
 * displays a Valorant-themed green dots buffer animation while loading,
 * and transparently falls back to the local bundled asset if Cloudinary fails or is unavailable.
 */
export const CloudImage: React.FC<CloudImageProps> = ({
  src,
  maxWidth,
  cloudinaryQuality = 'auto:best' as CloudinaryTransformOptions['quality'],
  showLoaderLabel,
  className = '',
  onLoad,
  onError,
  ...rest
}) => {
  const localFallback = normalizeLocalImagePath(src);
  const cloudinarySrc = getCloudinaryUrl(src, { maxWidth, quality: cloudinaryQuality });
  const [useFallback, setUseFallback] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setUseFallback(false);
  }, [src]);

  const resolvedSrc = !useFallback && cloudinarySrc ? cloudinarySrc : localFallback;

  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
  }, [resolvedSrc]);

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement, Event>) => {
    setIsLoading(false);
    if (onLoad) {
      onLoad(e);
    }
  };

  const handleError = (e: React.SyntheticEvent<HTMLImageElement, Event>) => {
    if (!useFallback && cloudinarySrc && localFallback && resolvedSrc !== localFallback) {
      setUseFallback(true);
      return;
    }
    setIsLoading(false);
    if (onError) {
      onError(e);
    }
  };

  const isCompact = maxWidth !== undefined && maxWidth <= 300;
  const shouldShowLabel = showLoaderLabel ?? !isCompact;

  return (
    <div className="relative w-full h-full flex items-center justify-center">
      {isLoading && (
        <div
          aria-label="Loading image"
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-[#0a1117]/85 backdrop-blur-sm pointer-events-none select-none"
        >
          {!isCompact && (
            <>
              <div className="absolute top-2 left-2 w-2.5 h-2.5 border-t border-l border-valo-green/50" />
              <div className="absolute top-2 right-2 w-2.5 h-2.5 border-t border-r border-valo-green/50" />
              <div className="absolute bottom-2 left-2 w-2.5 h-2.5 border-b border-l border-valo-green/50" />
              <div className="absolute bottom-2 right-2 w-2.5 h-2.5 border-b border-r border-valo-green/50" />
            </>
          )}

          <div className="flex items-center gap-1.5">
            {[0, 1, 2].map((dot) => (
              <motion.span
                key={dot}
                animate={{
                  scale: [0.7, 1.25, 0.7],
                  opacity: [0.3, 1, 0.3],
                }}
                transition={{
                  repeat: Infinity,
                  duration: 0.9,
                  delay: dot * 0.18,
                  ease: 'easeInOut',
                }}
                className={`${
                  isCompact ? 'w-1.5 h-1.5' : 'w-2.5 h-2.5'
                } rounded-full bg-valo-green shadow-[0_0_10px_rgba(22,255,141,0.85)]`}
              />
            ))}
          </div>

          {shouldShowLabel && (
            <span className="font-mono text-[9px] tracking-[0.25em] text-valo-green/75 uppercase">
              // BUFFERING
            </span>
          )}
        </div>
      )}

      <img
        ref={imgRef}
        src={resolvedSrc}
        onLoad={handleLoad}
        onError={handleError}
        className={`${className}${isLoading ? ' opacity-0' : ''}`}
        {...rest}
      />
    </div>
  );
};
