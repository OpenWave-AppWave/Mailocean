import { eventApi } from "@/lib/connect/mail";

/** The worker's next minute starts the series. */
export const POST = (request: Request) => eventApi.handle(request);
