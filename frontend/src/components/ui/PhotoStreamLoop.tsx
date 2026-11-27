import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { Expand } from 'lucide-react';
import { valoAudio } from '../../utils/audio';
import { CloudImage } from './CloudImage';

interface PhotoStreamLoopProps {
  images: string[];
  onSelectImage: (image: string) => void;
  isPausedModal?: boolean;
}

interface ConveyorRowProps {
  images: string[];
  direction: 1 | -1;
  itemMetrics: { width: number; height: number; gap: number };
  onSelectImage: (image: string) => void;
  isPausedModal: boolean;
}

const ConveyorRow: React.FC<ConveyorRowProps> = ({
  images,
  direction,
  itemMetrics,
  onSelectImage,
  isPausedModal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const loopImages = images.length > 0 ? [...images, ...images, ...images] : [];
  const singleSetWidth = images.length * (itemMetrics.width + itemMetrics.gap);

  const baseSpeed = direction * 1.0;
  const offsetRef = useRef(0);
  const velocityRef = useRef(baseSpeed);

  const isPointerDownRef = useRef(false);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);
  const hasDraggedRef = useRef(false);
  const lastDragX = useRef(0);
  const lastDragTime = useRef(0);
  const isHoveredRef = useRef(false);
  const isModalOpenRef = useRef(isPausedModal);

  useEffect(() => {
    isModalOpenRef.current = isPausedModal;
  }, [isPausedModal]);

  useEffect(() => {
    let animId: number;

    const tick = () => {
      const setW = singleSetWidth;

      if (!isModalOpenRef.current && setW > 0) {
        if (!isPointerDownRef.current) {
          const targetCruise = isHoveredRef.current ? direction * 0.35 : baseSpeed;
          velocityRef.current = velocityRef.current * 0.95 + targetCruise * 0.05;
          offsetRef.current += velocityRef.current;
        }

        if (offsetRef.current >= setW) {
          offsetRef.current -= setW;
        } else if (offsetRef.current < 0) {
          offsetRef.current += setW;
        }

        if (trackRef.current) {
          trackRef.current.style.transform = `translate3d(${offsetRef.current.toFixed(2)}px, 0px, 0px)`;
        }
      }

      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [singleSetWidth, baseSpeed, direction]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || isModalOpenRef.current) return;

    isPointerDownRef.current = true;
    hasDraggedRef.current = false;
    dragStartPos.current = { x: e.clientX, y: e.clientY };
    lastDragX.current = e.clientX;
    lastDragTime.current = Date.now();
    velocityRef.current = 0;
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isPointerDownRef.current || !dragStartPos.current) return;

    const deltaXFromStart = e.clientX - dragStartPos.current.x;
    const deltaYFromStart = e.clientY - dragStartPos.current.y;

    if (!hasDraggedRef.current) {
      if (Math.hypot(deltaXFromStart, deltaYFromStart) > 6) {
        hasDraggedRef.current = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch (_) {}
      }
    }

    if (hasDraggedRef.current) {
      const now = Date.now();
      const dt = Math.max(1, now - lastDragTime.current);
      const dx = e.clientX - lastDragX.current;

      offsetRef.current += dx;
      velocityRef.current = (dx / dt) * 16;

      lastDragX.current = e.clientX;
      lastDragTime.current = now;

      if (singleSetWidth > 0) {
        if (offsetRef.current >= singleSetWidth) {
          offsetRef.current -= singleSetWidth;
        } else if (offsetRef.current < 0) {
          offsetRef.current += singleSetWidth;
        }
      }

      if (trackRef.current) {
        trackRef.current.style.transform = `translate3d(${offsetRef.current.toFixed(2)}px, 0px, 0px)`;
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isPointerDownRef.current) return;
    isPointerDownRef.current = false;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch (_) {}

    if (hasDraggedRef.current) {
      const maxFlick = 40;
      velocityRef.current = Math.max(-maxFlick, Math.min(maxFlick, velocityRef.current));

      if (Math.abs(velocityRef.current) < 0.5) {
        velocityRef.current = baseSpeed;
      }
    }

    dragStartPos.current = null;
    setTimeout(() => {
      hasDraggedRef.current = false;
    }, 80);
  };

  const handleCardClick = useCallback(
    (e: React.MouseEvent, img: string) => {
      e.stopPropagation();
      if (hasDraggedRef.current) return;

      velocityRef.current = 0;
      valoAudio.playClick();
      onSelectImage(img);
    },
    [onSelectImage]
  );

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onMouseEnter={() => { isHoveredRef.current = true; }}
      onMouseLeave={() => { isHoveredRef.current = false; }}
      className="relative w-full cursor-grab active:cursor-grabbing touch-pan-y py-2 overflow-hidden"
    >
      <div
        ref={trackRef}
        className="flex will-change-transform"
        style={{
          gap: `${itemMetrics.gap}px`,
          marginLeft: `-${singleSetWidth}px`,
        }}
      >
        {loopImages.map((img, i) => (
          <div
            key={`${img}-${i}`}
            onClick={(e) => handleCardClick(e, img)}
            style={{
              width: `${itemMetrics.width}px`,
              height: `${itemMetrics.height}px`,
              flexShrink: 0,
            }}
            className="group relative cursor-pointer clip-path-valo border border-white/15 bg-[#111111] shadow-[0_10px_25px_rgba(0,0,0,0.6)] transition-all duration-300 hover:border-valo-green hover:shadow-[0_0_30px_rgba(22,255,141,0.35)] hover:-translate-y-2 overflow-hidden"
          >
            <CloudImage
              src={img}
              alt={`Sector Archive ${i + 1}`}
              maxWidth={800}
              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105 pointer-events-none"
              loading="lazy"
              draggable={false}
            />

            <div className="absolute top-2 left-2 w-2.5 h-2.5 border-t border-l border-white/40 group-hover:border-valo-green pointer-events-none transition-colors" />
            <div className="absolute top-2 right-2 w-2.5 h-2.5 border-t border-r border-white/40 group-hover:border-valo-green pointer-events-none transition-colors" />
            <div className="absolute bottom-2 left-2 w-2.5 h-2.5 border-b border-l border-white/40 group-hover:border-valo-green pointer-events-none transition-colors" />
            <div className="absolute bottom-2 right-2 w-2.5 h-2.5 border-b border-r border-white/40 group-hover:border-valo-green pointer-events-none transition-colors" />

            <div className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200 bg-black/80 border border-valo-green/60 p-1.5 text-valo-green backdrop-blur-md clip-path-valo pointer-events-none shadow-md">
              <Expand size={15} />
            </div>

            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none flex items-end justify-between p-3">
              <span className="font-mono text-[10px] text-white/90 uppercase tracking-widest font-bold">
                EXPAND LOG
              </span>
              <span className="font-mono text-[9px] text-valo-green uppercase tracking-widest">
                CLICK TO VIEW
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const PhotoStreamLoop: React.FC<PhotoStreamLoopProps> = ({
  images,
  onSelectImage,
  isPausedModal = false,
}) => {
  const [itemMetrics, setItemMetrics] = useState({
    width: 320,
    height: 210,
    gap: 20,
  });

  useEffect(() => {
    const updateMetrics = () => {
      const w = window.innerWidth;
      if (w >= 1024) {
        setItemMetrics({ width: 320, height: 210, gap: 24 });
      } else if (w >= 640) {
        setItemMetrics({ width: 260, height: 175, gap: 18 });
      } else {
        setItemMetrics({ width: 210, height: 145, gap: 14 });
      }
    };

    updateMetrics();
    window.addEventListener('resize', updateMetrics);
    return () => window.removeEventListener('resize', updateMetrics);
  }, []);

  // Offset the second row by half the array so identical photos don't align vertically
  const secondRowImages = useMemo(() => {
    if (images.length <= 1) return images;
    const half = Math.floor(images.length / 2);
    return [...images.slice(half), ...images.slice(0, half)];
  }, [images]);

  return (
    <div className="relative w-full overflow-hidden py-8 select-none">
      {/* Edge Vignette Fades */}
      <div className="pointer-events-none absolute left-0 top-0 bottom-0 w-16 sm:w-28 lg:w-40 bg-gradient-to-r from-valo-bg via-valo-bg/80 to-transparent z-20" />
      <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-16 sm:w-28 lg:w-40 bg-gradient-to-l from-valo-bg via-valo-bg/80 to-transparent z-20" />

      <div className="flex flex-col gap-4 sm:gap-5">
        <ConveyorRow
          images={images}
          direction={1}
          itemMetrics={itemMetrics}
          onSelectImage={onSelectImage}
          isPausedModal={isPausedModal}
        />
        <ConveyorRow
          images={secondRowImages}
          direction={-1}
          itemMetrics={itemMetrics}
          onSelectImage={onSelectImage}
          isPausedModal={isPausedModal}
        />
      </div>
    </div>
  );
};
