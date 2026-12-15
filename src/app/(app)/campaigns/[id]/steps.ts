/** The draft flow's steps, in order; each is also a tab once the campaign is launched. */
export const STEPS = ["audience", "sequence", "schedule", "review"] as const;
export type StepName = (typeof STEPS)[number];
