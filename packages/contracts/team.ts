export interface LocalTeamRun {
  id: string;
  prompt: string;
  status: string;
  result: string;
  publishedId: number | null;
  progress: { key: string; text: string }[];
}

export const teamEventTypes = ["team.task", "team.member"] as const;

export const sharedTeamResultLimit = 12000;
export function sharedTeamResult(text: string) {
  const characters = Array.from(text.trim());
  return { text: characters.slice(0, sharedTeamResultLimit).join(""), truncated: characters.length > sharedTeamResultLimit };
}
