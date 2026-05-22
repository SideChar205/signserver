export const pendingPolls = new Map<string, (value: { status: string; docId: string }) => void>()
