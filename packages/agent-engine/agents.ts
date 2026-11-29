export interface AgentSpec {
  id: string;
  name: string;
  prompt: string;
  tools: string[];
  limits: { timeoutSeconds: number; maxToolCalls: number };
}