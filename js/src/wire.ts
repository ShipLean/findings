/** The body of `POST /v1/findings`, as both packages send it. */
export type Tags = Record<string, string | number | boolean>;

export interface Batch {
  app: string;
  library: string;
  /** On the batch from a web page, on each event from an MCP server. */
  person?: string;
  /** The session, on the batch from a web page: 16 to 64 of `A-Z a-z 0-9 _ -`. */
  session?: string;
  /** Unix milliseconds on the sender's clock, as `at` is. */
  sent: number;
  events: BatchEvent[];
}

export interface BatchEvent {
  name: string;
  number?: number;
  tags?: Tags;
  at: number;
  installation?: string;
  person?: string;
  outcome?: 'ok' | 'error';
  durationMs?: number;
  agent?: Agent;
}

export interface Agent {
  clientInfo: string | null;
  originator: string | null;
  userAgent: string | null;
}
