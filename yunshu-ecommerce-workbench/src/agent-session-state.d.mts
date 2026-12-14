export interface AgentSelection { id: string; epoch: number; }
export interface AgentRequestToken extends AgentSelection { revision: number; sequence: number; }
export function isAgentChatPath(path: string): boolean;
export function agentSessionRoute(path: string): {valid: boolean; id: string};
export function agentSessionPath(id?: string): string;
export function createAgentSessionState(): {
  select(id: string): AgentSelection;
  selection(): AgentSelection;
  isCurrent(token: AgentSelection | null): boolean;
  beginRead(): AgentRequestToken | null;
  acceptRead(token: AgentRequestToken | null): boolean;
  finishRead(token: AgentRequestToken | null): void;
  beginMutation(): AgentRequestToken;
  acceptMutation(token: AgentRequestToken): boolean;
  finishMutation(token: AgentRequestToken): void;
};
