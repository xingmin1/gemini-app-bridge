export type SessionStatus =
  | "ready"
  | "generating"
  | "awaiting_research_plan"
  | "awaiting_task_approval"
  | "quota_limited"
  | "needs_login"
  | "needs_human_verification"
  | "disconnected"
  | "error";

export type ConnectionMode = "orca" | "extension" | "cdp" | "persistent_profile";

export type DriverKind = "orca" | "playwright" | "extension";

export type BrowserChannel = "chrome" | "msedge" | "chromium";

export type GeminiFeature = "default" | "deep_research" | "create_image" | "canvas";

export type GeminiChatMode = "chat" | "task";

export type TaskApprovalMode = "report_only" | "auto_allow_once";

export type IsolationMode = "temporary" | "session";

export interface SessionSnapshot {
  status: SessionStatus;
  url: string;
  conversationId: string | null;
  title: string | null;
  currentModel: string | null;
  connectionMode: ConnectionMode;
  chatMode?: GeminiChatMode;
  taskGoalStatus?: string;
  taskStepCount?: number;
  temporaryActive?: boolean;
  isolatedTabId?: number;
  isolatedTabOpen?: boolean;
  transport?: "zero_tab_fast_rpc" | "dom";
  actionRequired?: string;
  errorDetail?: string;
}

export interface CodeBlock {
  language: string;
  code: string;
}

export interface SourceLink {
  title: string;
  url: string;
  domain: string;
}

export interface CanvasArtifact {
  title: string;
  content: string;
  language?: string;
}

export interface ExtractedImageRaw {
  url: string;
  alt?: string;
  width: number;
  height: number;
  mimeType?: string;
  base64?: string;
  extractionError?: string;
}

export interface SavedImageArtifact {
  path: string;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
  alt?: string;
}

export interface FailedImageArtifact {
  url: string;
  reason: string;
}

export interface ExtractedArtifactRaw {
  name: string;
  url?: string;
  mimeType?: string;
  base64?: string;
  bytes?: number;
  source?: "sandbox" | "link" | "card" | "blob" | "data_url" | "code_block" | "image" | "canvas";
  extractionError?: string;
}

export interface SavedDownloadArtifact {
  name: string;
  path: string;
  bytes: number;
  mimeType: string;
  source?: string;
}

export interface FailedDownloadArtifact {
  name: string;
  url?: string;
  reason: string;
}

export interface RawDomResponseExtraction {
  cleanedHtml: string;
  plainText: string;
  thoughts?: string;
  codeBlocks: CodeBlock[];
  sources?: SourceLink[];
  canvas?: CanvasArtifact;
  images?: ExtractedImageRaw[];
  artifacts?: ExtractedArtifactRaw[];
}

export interface ExtractedResponse {
  markdown: string;
  plainText: string;
  thoughts?: string;
  codeBlocks: CodeBlock[];
  sources: SourceLink[];
  canvas?: CanvasArtifact;
  images: ExtractedImageRaw[];
  artifacts?: ExtractedArtifactRaw[];
}

export interface SendMessageResponse extends ExtractedResponse {
  stoppedEarly: boolean;
  timedOut: boolean;
  durationMs: number;
  uiBanner?: string;
}

export interface ConversationTurn {
  index: number;
  userText: string;
  assistantMarkdown: string;
  assistantPlainText: string;
  thoughts?: string;
  codeBlocks: CodeBlock[];
  sources?: SourceLink[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  url: string;
  pinned: boolean;
  active: boolean;
}

export interface ModelOption {
  label: string;
  description?: string;
  selected: boolean;
  disabled: boolean;
}

export interface GemSummary {
  id: string;
  name: string;
  description?: string;
  prompt?: string | null;
  predefined: boolean;
  kind?: "gem" | "skill";
  enabled?: boolean;
  versionId?: string;
}

export interface MountedSkillSpec {
  id: string;
  name: string;
  description?: string;
  prompt: string;
  enabled?: boolean;
}

export interface RpcProgressEvent {
  stage: string;
  textChars?: number;
  thoughtChars?: number;
  elapsedMs?: number;
  cid?: string;
}

export interface UsageWindow {
  name: string;
  poolType: string;
  percentUsed: number;
  resetsAt?: string;
  spanSeconds: number;
}

export interface UsageSnapshot {
  ok: boolean;
  subscriptionTier?: string | null;
  windows: UsageWindow[];
  fetchedAt: number;
  cached?: boolean;
  error?: string;
}

export type TokenAuthStatus =
  | "unknown"
  | "valid"
  | "refreshing"
  | "expired"
  | "needs_login"
  | "needs_human_verification"
  | "error";

export interface TokenStatusSnapshot {
  authSlot: number;
  slotLabel: string;
  status: TokenAuthStatus;
  hasToken: boolean;
  expired: boolean;
  tokenPreview: string | null;
  updatedAt: number | null;
  expiresAt: number | null;
  remainingMs: number;
  source: string | null;
  bl: string | null;
  lastAutoRefreshAt: number | null;
  autoRefreshCount: number;
  lastError: string | null;
  lastFailureAt: number | null;
  inCooldown: boolean;
  cooldownRemainingMs: number;
  everSucceeded: boolean;
  usageSummary?: {
    subscriptionTier: string | null;
    windows: UsageWindow[];
    fetchedAt: number;
  };
}

export interface TokenRefreshResult {
  ok: boolean;
  status: TokenAuthStatus;
  source: string | null;
  authSlot: number;
  slotLabel: string;
  elapsedMs: number;
  error?: string;
  tokenStatus: TokenStatusSnapshot;
  usage?: UsageSnapshot;
}

export interface PreparedUploadFile {
  name: string;
  path: string;
  mimeType: string;
  bytes: number;
  base64: string;
}

export interface StreamProbe {
  userCount: number;
  responseCount: number;
  stopVisible: boolean;
  busyVisible: boolean;
  actionBarVisible: boolean;
  researchPlanVisible: boolean;
  taskApprovalVisible?: boolean;
  taskApprovalPrompt?: string | null;
  taskApprovalButtons?: string[];
  taskGoalStatus?: string | null;
  taskStepCount?: number;
  lastHtmlLength: number;
  lastHtmlHash: string;
  lastHtmlNonEmpty: boolean;
  bannerText: string | null;
  quotaLimited: boolean;
  quietElapsedMs?: number;
}

export interface AppConfig {
  driver: DriverKind;
  orcaWorktree?: string;
  orcaProfile?: string;
  appUrl: string;
  authUser?: string;
  authUserPool?: string[];
  userDataDir: string;
  cdpUrl?: string;
  browserChannel: BrowserChannel;
  headless: boolean;
  allowLocalUrl: boolean;
  quiescenceMs: number;
  debug: boolean;
  extensionPort: number;
  extensionToken?: string;
  extensionId?: string;
  extensionAllowedTestOrigin?: string;
  bridgeConfigPath: string;
  sessionsPath: string;
  cleanupQueuePath: string;
  sessionTtlMs: number;
  outputRoot?: string;
}
