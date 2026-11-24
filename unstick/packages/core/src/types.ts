export type AgentFormat = 'claude' | 'codex' | 'antigravity' | 'unknown';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
}

export type NormalizedEventKind =
  | 'user_prompt'
  | 'assistant_text'
  | 'tool_call'
  | 'tool_result'
  | 'system'
  | 'token_usage';

export interface NormalizedEvent {
  id: string;
  sessionId: string;
  agent: AgentFormat;
  turnIndex: number;
  lineNumber: number;
  timestamp: string;
  kind: NormalizedEventKind;
  toolCallId?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolInputRaw?: string;
  toolOutput?: string;
  toolOutputLength?: number;
  isError?: boolean;
  errorText?: string;
  filePath?: string;
  isFileMutation?: boolean;
  isSubagentSpawn?: boolean;
  usage?: TokenUsage;
  cwd?: string;
  model?: string;
}

export type DetectorId =
  | 'repeated_tool_call'
  | 'repeated_error'
  | 'no_file_changes'
  | 'error_storm'
  | 'context_bloat'
  | 'wasteful_subagent';

export type CauseId =
  | 'waiting_for_input'
  | 'truncated_or_unseen_output'
  | 'missing_stop_rule'
  | 'bloated_context'
  | 'repeated_identical_calls'
  | 'error_storm'
  | 'wasteful_subagent';

export interface EvidenceItem {
  turnIndex: number;
  lineNumber: number;
  toolName?: string;
  summary: string;
  snippet?: string;
}

export interface Detection {
  detectorId: DetectorId;
  confidence: number; // 0..1
  severity: 'low' | 'medium' | 'high';
  summary: string;
  evidence: EvidenceItem[];
  estimatedWastedTokens: number;
}

export interface Diagnosis {
  cause: CauseId;
  title: string;
  explanation: string;
  confidence: number;
  evidence: EvidenceItem[];
  estimatedTokensPerTurn: number;
  estimatedContinuingCostTokens: number;
  estimatedContinuingCostUsd: number;
  costNote: string;
  detections: Detection[];
}

export type FixKind = 'file_edit' | 'redirect_message' | 'slash_command';

export interface FixProposal {
  id: string;
  cause: CauseId;
  title: string;
  explanation: string;
  kind: FixKind;
  targetFile?: string;
  diff?: string;
  newContent?: string;
  redirectMessage?: string;
  slashCommand?: string;
  estimatedTokensSaved: number;
  estimatedUsdSaved: number;
}

export interface DetectorThresholds {
  minConfidence: number; // Default 0.72 — prefer missing a loop over false positives
  repeatedToolCallCount: number; // Default 3
  repeatedErrorCount: number; // Default 3
  noFileChangesTurns: number; // Default 6
  errorStormWindow: number; // Default 6 tool results
  errorStormRatio: number; // Default 0.5 (>=50%)
  contextBloatSameFileReads: number; // Default 3
  contextBloatOversizedResultChars: number; // Default 16000
  wastefulSubagentCount: number; // Default 3
  usdPerMillionInputTokens: number; // Default 3.0
  usdPerMillionOutputTokens: number; // Default 15.0
  usdPerMillionCacheWriteTokens: number; // Default 3.75
  usdPerMillionCacheReadTokens: number; // Default 0.30
  continuingTurnsEstimate: number; // Default 5
}

export const DEFAULT_THRESHOLDS: DetectorThresholds = {
  minConfidence: 0.72,
  repeatedToolCallCount: 3,
  repeatedErrorCount: 3,
  noFileChangesTurns: 6,
  errorStormWindow: 6,
  errorStormRatio: 0.5,
  contextBloatSameFileReads: 3,
  contextBloatOversizedResultChars: 16000,
  wastefulSubagentCount: 3,
  usdPerMillionInputTokens: 3.0,
  usdPerMillionOutputTokens: 15.0,
  usdPerMillionCacheWriteTokens: 3.75,
  usdPerMillionCacheReadTokens: 0.3,
  continuingTurnsEstimate: 5,
};

export interface SavingsRecord {
  id: string;
  timestamp: string;
  sessionId: string;
  agent: AgentFormat;
  cause: CauseId;
  confidence: number;
  accepted: boolean;
  fixKind?: FixKind;
  scope?: 'current_session' | 'future_sessions';
  estimatedTokensSaved: number;
  estimatedUsdSaved: number;
}
