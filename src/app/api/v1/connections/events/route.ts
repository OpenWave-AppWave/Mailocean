import { handleEvent } from "@/lib/connect/connections";
import { limited } from "@/lib/connect/limited";

// Anyone may call it: the signature of a connection decides.
export const POST = (request: Request) => limited("ocean-events", request, 600, () => handleEvent(request));
