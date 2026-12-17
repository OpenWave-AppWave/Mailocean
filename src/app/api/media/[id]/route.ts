import { memberForRead, unauthorized } from "@/lib/api-auth";
import { getMediaFile } from "@/lib/media";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Members only: library files for thumbnails and previews. The type is the one checked at upload.
export async function GET(request: Request, { params }: RouteContext<"/api/media/[id]">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id } = await params;
  const file = UUID.test(id) ? await getMediaFile(id) : null;
  if (!file) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.contentType,
      // PDFs open as downloads, never inside the app; the sandbox policy comes from next.config.ts.
      // Headers carry bytes only: Polish letters go in the RFC 5987 form.
      "Content-Disposition": `${file.kind === "pdf" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
