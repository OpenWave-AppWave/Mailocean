import Image from "next/image";

/** A service's logo (static files in public/integrations, taken from each service's own site icon). */
export function AppIcon({ app, size = 24 }: { app: string; size?: number }) {
  return <Image src={`/integrations/${app}.png`} alt="" width={size} height={size} className="shrink-0 rounded-[5px] bg-white ring-1 ring-border" style={{ width: size, height: size }} />;
}
