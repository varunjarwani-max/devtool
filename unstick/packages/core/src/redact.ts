const SECRET_PATTERNS: Array<{ name: string; regex: RegExp; replacement: string }> = [
  // PEM private key blocks (must run early before line-oriented patterns)
  {
    name: 'private_key',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  // Stripe live/test secret & restricted keys
  { name: 'stripe_key', regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_STRIPE_KEY]' },
  // Anthropic / OpenAI / generic sk- keys
  { name: 'sk_key', regex: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // GitHub tokens
  { name: 'github_token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_GITHUB_TOKEN]' },
  { name: 'github_pat', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: '[REDACTED_GITHUB_TOKEN]' },
  // Google / Gemini API keys
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{25,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  // AWS access key IDs
  { name: 'aws_access_key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY_ID]' },
  // AWS secret access key assignments
  {
    name: 'aws_secret_key',
    regex: /\b(AWS_SECRET_ACCESS_KEY|aws_secret_access_key)\s*([=:])\s*(["']?)([A-Za-z0-9/+=]{40})\3/g,
    replacement: '$1$2$3[REDACTED_AWS_SECRET]$3',
  },
  // Slack tokens
  { name: 'slack_token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, replacement: '[REDACTED_SLACK_TOKEN]' },
  // Bare JWTs (header.payload.signature)
  {
    name: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  // Bearer auth headers & raw Bearer tokens
  { name: 'bearer_token', regex: /(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, replacement: '$1[REDACTED_TOKEN]' },
  { name: 'bearer_raw', regex: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}\b/g, replacement: '$1[REDACTED_TOKEN]' },
  // URLs with embedded credentials (http, https, postgres, postgresql, mysql, mongodb, redis, amqp, etc.)
  {
    name: 'url_creds',
    regex: /([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    replacement: '$1[REDACTED_USER]:[REDACTED_PASS]@',
  },
  // CLI flags: --password <val>, --password=<val>, --token <val>, --secret <val>, --api-key <val>
  {
    name: 'cli_secret_flag',
    regex: /(--(?:password|passwd|token|secret|api-key|apikey)(?:=|\s+))(["']?)([^\s"']+)\2/gi,
    replacement: '$1$2[REDACTED]$2',
  },
  // curl -u user:pass or --user user:pass
  {
    name: 'curl_user_flag',
    regex: /(\bcurl\b[^\n]*?\s(?:-u|--user)(?:=|\s+))(["']?)([^:\s"']+):([^\s"']+)\2/gi,
    replacement: '$1$2$3:[REDACTED]$2',
  },
  // Generic env / config key=value assignments with sensitive names
  {
    name: 'env_secret',
    regex: /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|AUTH_KEY|CLIENT_SECRET)[A-Z0-9_]*)\s*([=:])\s*(["']?)([^\s"']{8,})\3/gi,
    replacement: '$1$2$3[REDACTED]$3',
  },
];

/**
 * Redacts API keys, tokens, JWTs, DB URLs, CLI password flags, private keys,
 * and credential assignments before any display, export, log, or optional LLM call.
 */
export function redactSecrets(input: string): string {
  if (!input) return input;
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern.regex, pattern.replacement);
  }
  return out;
}

export function redactObject<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObject(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = redactObject(v);
    }
    return result as T;
  }
  return value;
}
