export interface RawFeedback {
  agentId: string;
  client: string;
  index: string;
  value: string;
  decimals: number;
  tag1: string;
  tag2: string;
  hasUri: boolean;
  hasHash: boolean;
  block: number;
  time: number;
  tx: string;
  /** Set when the time was estimated from the block number (RPC scan). */
  timeApprox?: boolean;
}
