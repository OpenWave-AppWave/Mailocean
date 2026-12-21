import Image from "next/image";

/** A library image from the members-only media route, scaled down to fit `size` px. */
export function MediaThumb({ id, alt, size = 160, className = "" }: { id: string; alt: string; size?: number; className?: string }) {
  return (
    <Image
      src={`/api/media/${id}`}
      alt={alt}
      width={size}
      height={size}
      unoptimized
      loading="lazy"
      className={`rounded-xs bg-muted object-contain outline-1 -outline-offset-1 outline-foreground/10 ${className}`}
      style={{ width: "auto", height: "auto", maxWidth: `min(100%, ${size}px)`, maxHeight: size }}
    />
  );
}
