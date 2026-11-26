import { Detection, NormalizedEvent } from '../types.js';
import { redactSecrets } from '../redact.js';

export interface LlmDiagnosisConfig {
  enabled: boolean; // OFF by default
  provider: 'huggingface' | 'anthropic' | 'openai';
  apiKey?: string;
  model?: string;
}

export interface RedactedLlmPayload {
  provider: 'huggingface' | 'anthropic' | 'openai';
  model: string;
  excerpt: string;
  byteLength: number;
}

export const DEFAULT_LLM_CONFIG: LlmDiagnosisConfig = {
  enabled: false,
  provider: 'huggingface',
};

/**
 * Builds a strictly redacted, compact excerpt of recent events
 * so the user can inspect exactly what would be sent before approving.
 */
export function buildRedactedExcerpt(events: NormalizedEvent[], detections: Detection[]): string {
  const recent = events.slice(-15).map((e) => {
    const parts = [`[turn ${e.turnIndex}] ${e.kind}`];
    if (e.toolName) parts.push(`tool=${e.toolName}`);
    if (e.filePath) parts.push(`file=${e.filePath}`);
    if (e.isError) parts.push('ERROR=true');
    if (e.toolInputRaw) parts.push(`input=${redactSecrets(e.toolInputRaw).slice(0, 200)}`);
    if (e.errorText) parts.push(`err=${redactSecrets(e.errorText).slice(0, 200)}`);
    return parts.join(' | ');
  });

  const detLines = detections.map(
    (d) => `- ${d.detectorId} (conf=${d.confidence.toFixed(2)}): ${redactSecrets(d.summary)}`
  );

  return [
    'Detections:',
    ...detLines,
    '',
    'Recent Redacted Events:',
    ...recent,
  ].join('\n');
}

export function prepareLlmDiagnosisPayload(
  events: NormalizedEvent[],
  detections: Detection[],
  config: LlmDiagnosisConfig
): RedactedLlmPayload {
  const model =
    config.model ??
    (config.provider === 'huggingface'
      ? process.env.HUGGINGFACE_MODEL ?? 'meta-llama/Meta-Llama-3-8B-Instruct:fastest'
      : config.provider === 'anthropic'
        ? 'claude-3-5-haiku-latest'
        : 'gpt-4o-mini');
  const excerpt = buildRedactedExcerpt(events, detections);
  return {
    provider: config.provider,
    model,
    excerpt,
    byteLength: Buffer.byteLength(excerpt, 'utf8'),
  };
}

/**
 * Optional LLM diagnosis tier.
 * OFF by default; refuses to make any network call unless enabled=true,
 * userConfirmed=true, and an API key is provided.
 */
export async function runOptionalLlmDiagnosis(
  payload: RedactedLlmPayload,
  config: LlmDiagnosisConfig,
  userConfirmed: boolean
): Promise<string> {
  if (!config.enabled) {
    throw new Error('Optional LLM diagnosis tier is OFF by default. Enable it explicitly to use.');
  }
  if (!userConfirmed) {
    throw new Error('LLM diagnosis requires explicit user confirmation after reviewing the redacted excerpt.');
  }
  const apiKey = config.apiKey ?? (
    config.provider === 'huggingface'
      ? process.env.HUGGINGFACE_ACCESS_TOKEN
      : config.provider === 'anthropic'
        ? process.env.ANTHROPIC_API_KEY
        : process.env.OPENAI_API_KEY
  );
  if (!apiKey) {
    throw new Error(`Missing API key for ${config.provider}. Provide your own key via env or config.`);
  }

  const systemPrompt =
    'You are diagnosing why a coding agent is stuck based on redacted session excerpts. Give a concise 2-sentence root cause and 1 concrete fix.';

  if (config.provider === 'huggingface') {
    const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: payload.model,
        max_tokens: 256,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: payload.excerpt },
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`Hugging Face Inference API error: ${res.status} ${res.statusText}`);
    }
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content ?? 'No diagnosis returned.';
  }

  if (config.provider === 'anthropic') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: payload.model,
        max_tokens: 256,
        system: systemPrompt,
        messages: [{ role: 'user', content: payload.excerpt }],
      }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic API error: ${res.status} ${res.statusText}`);
    }
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return data.content?.[0]?.text ?? 'No diagnosis returned.';
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: payload.model,
      max_tokens: 256,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: payload.excerpt },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI API error: ${res.status} ${res.statusText}`);
  }
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return data.choices?.[0]?.message?.content ?? 'No diagnosis returned.';
}
