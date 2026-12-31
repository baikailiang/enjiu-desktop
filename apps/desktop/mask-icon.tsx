import type { CSSProperties } from "react";

export function MaskIcon({ icon, className }: { icon: string; className?: string }) {
  const source = `url("./icons/${icon}.svg")`;
  return (
    <span
      className={("icon-mask " + (className ?? "")).trim()}
      aria-hidden="true"
      style={{ WebkitMaskImage: source, maskImage: source } as CSSProperties}
    />
  );
}
