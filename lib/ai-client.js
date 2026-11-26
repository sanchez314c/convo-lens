const FETCH_TIMEOUT_MS = 300000; // 5 minutes — reasoning models need time
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 10000;
const RETRY_BACKOFF_MULTIPLIER = 2;

// ---------------------------------------------------------------------------
// Provider & Model Registry
// ---------------------------------------------------------------------------

const PROVIDERS = {
  minimax: {
    name: 'MiniMax',
    type: 'apikey',
    baseUrl: 'https://api.minimax.io/v1',
    envKey: 'MINIMAX_API_KEY',
    models: [
      { id: 'MiniMax-M2.7', label: 'MiniMax M2.7', shortLabel: 'M2.7' },
      { id: 'MiniMax-M2.7-highspeed', label: 'MiniMax M2.7 Fast', shortLabel: 'M2.7F' },
      { id: 'MiniMax-M2.5', label: 'MiniMax M2.5', shortLabel: 'M2.5' },
      { id: 'MiniMax-M2.5-highspeed', label: 'MiniMax M2.5 Fast', shortLabel: 'M2.5F' },
    ],
    defaultModel: 'MiniMax-M2.7',
  },
  zai: {
    name: 'Z.ai (GLM)',
    type: 'apikey',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    envKey: 'ZAI_API_KEY',
    models: [
      { id: 'glm-5.1', label: 'GLM-5.1', shortLabel: 'GLM-5.1' },
      { id: 'glm-5', label: 'GLM-5', shortLabel: 'GLM-5' },
      { id: 'glm-5-turbo', label: 'GLM-5 Turbo', shortLabel: 'GLM-5T' },
      { id: 'glm-4.7-flashx', label: 'GLM-4.7 FlashX', shortLabel: '4.7FX' },
      { id: 'glm-4.7-flash', label: 'GLM-4.7 Flash (Free)', shortLabel: '4.7F' },
    ],
    defaultModel: 'glm-5.1',
  },
};

const DEFAULT_PROVIDER = 'minimax';
const DEFAULT_MODEL = 'MiniMax-M2.7';

// ---------------------------------------------------------------------------
// AIClient
// ---------------------------------------------------------------------------

class AIClient {
  constructor(options = {}) {
    this._provider = options.provider || DEFAULT_PROVIDER;
    this._model = options.model || DEFAULT_MODEL;
    this._lastErrors = { zai: null, minimax: null };
  }

  // ─── Public Getters/Setters ──────────────────────────────────────────

  get provider() { return this._provider; }
  get model() { return this._model; }

  setProvider(provider) {
    if (PROVIDERS[provider]) {
      this._provider = provider;
      // Auto-select default model for this provider if current model doesn't belong
      const providerModels = PROVIDERS[provider].models.map(m => m.id);
      if (!providerModels.includes(this._model)) {
        this._model = PROVIDERS[provider].defaultModel;
      }
    }
  }

  setModel(model) {
    this._model = model;
  }

  setProviderAndModel(provider, model) {
    if (PROVIDERS[provider]) {
      this._provider = provider;
      this._model = model || PROVIDERS[provider].defaultModel;
    }
  }

  getConfig() {
    return {
      provider: this._provider,
      model: this._model,
      providers: PROVIDERS,
      defaultProvider: DEFAULT_PROVIDER,
      defaultModel: DEFAULT_MODEL,
    };
  }

  // ─── Completion ──────────────────────────────────────────────────────

  async complete(prompt, options = {}) {
    const provider = options.provider || this._provider;
    const model = options.model || this._model;
    const fallbackProvider = provider === 'zai' ? 'minimax' : 'zai';

    const completeFn = () => this._dispatch(provider, model, prompt, options);
    const fallbackFn = () => this._dispatch(
      fallbackProvider,
      PROVIDERS[fallbackProvider].defaultModel,
      prompt,
      options
    );

    try {
      return await this._withRetry(completeFn);
    } catch (primaryErr) {
      this._lastErrors[provider] = primaryErr.message;

      if (options.provider) throw primaryErr; // forced provider, no fallback

      const classification = this._classifyError(primaryErr, primaryErr.statusCode);
      if (!classification.retryable) throw primaryErr;

      console.error(`[AIClient] ${provider} failed, falling back to ${fallbackProvider}: ${primaryErr.message}`);

      try {
        return await this._withRetry(fallbackFn);
      } catch (fallbackErr) {
        this._lastErrors[fallbackProvider] = fallbackErr.message;
        const combined = new Error(
          `All providers failed. ${provider}: ${primaryErr.message} | ${fallbackProvider}: ${fallbackErr.message}`
        );
        combined.primaryError = primaryErr;
        combined.fallbackError = fallbackErr;
        throw combined;
      }
    }
  }

  _dispatch(provider, model, prompt, options) {
    if (provider === 'minimax') return this._completeMinimax(prompt, { ...options, model });
    if (provider === 'zai') return this._completeZAI(prompt, { ...options, model });
    throw new Error(`Unknown provider: ${provider}`);
  }

  // ─── Z.AI (OpenAI-compatible) ────────────────────────────────────────

  async _completeZAI(prompt, options = {}) {
    const apiKey = process.env.ZAI_API_KEY;
    if (!apiKey) {
      const err = new Error('ZAI_API_KEY environment variable is not set');
      err.statusCode = 401;
      throw err;
    }

    const model = options.model || PROVIDERS.zai.defaultModel;
    const temperature = options.temperature !== undefined ? options.temperature : 0.3;
    const systemPrompt = options.systemPrompt || '';
    const jsonMode = options.jsonMode || false;

    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const body = { model, messages, temperature, max_tokens: options.maxTokens || 4096 };
    if (jsonMode) body.response_format = { type: 'json_object' };

    let response;
    try {
      response = await fetch(`${PROVIDERS.zai.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (fetchErr) {
      const err = new Error(`Z.AI network error: ${fetchErr.message}`);
      err.code = fetchErr.code || fetchErr.name;
      throw err;
    }

    const responseBody = await response.json();

    if (!response.ok) {
      const errMsg = responseBody?.error?.message || responseBody?.message || `HTTP ${response.status}`;
      const err = new Error(`Z.AI error (${response.status}): ${errMsg}`);
      err.statusCode = response.status;
      throw err;
    }

    const msg = responseBody?.choices?.[0]?.message;
    let text = msg?.content;

    // Reasoning models may return content in reasoning_content with empty content
    if ((!text || text.trim() === '') && msg?.reasoning_content) {
      text = msg.reasoning_content;
    }

    if (text === undefined || text === null || text.trim() === '') {
      throw new Error('Z.AI returned empty response');
    }

    // Strip <think> reasoning blocks from content (GLM-5.1+, MiniMax M2.7+)
    text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    text = text.replace(/<think>[\s\S]*/g, '').trim();

    this._lastErrors.zai = null;
    return text;
  }

  // ─── MiniMax (OpenAI-compatible) ──────────────────────────────────────

  async _completeMinimax(prompt, options = {}) {
    const apiKey = process.env.MINIMAX_API_KEY;
    if (!apiKey) {
      const err = new Error('MINIMAX_API_KEY environment variable is not set');
      err.statusCode = 401;
      throw err;
    }

    const model = options.model || PROVIDERS.minimax.defaultModel;
    const temperature = options.temperature !== undefined ? options.temperature : 0.7;
    let systemPrompt = options.systemPrompt || '';
    const jsonMode = options.jsonMode || false;

    if (jsonMode && systemPrompt) {
      systemPrompt += '\n\nRespond with JSON only.';
    } else if (jsonMode) {
      systemPrompt = 'Respond with JSON only.';
    }

    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const body = { model, messages, temperature, max_tokens: options.maxTokens || 4096 };
    if (jsonMode) body.response_format = { type: 'json_object' };

    let response;
    try {
      response = await fetch(`${PROVIDERS.minimax.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (fetchErr) {
      const err = new Error(`MiniMax network error: ${fetchErr.message}`);
      err.code = fetchErr.code || fetchErr.name;
      throw err;
    }

    const responseBody = await response.json();

    if (!response.ok) {
      const errMsg = responseBody?.error?.message || responseBody?.message || `HTTP ${response.status}`;
      const err = new Error(`MiniMax error (${response.status}): ${errMsg}`);
      err.statusCode = response.status;
      throw err;
    }

    let text = responseBody?.choices?.[0]?.message?.content;
    if (text === undefined || text === null || (typeof text === 'string' && text.trim() === '')) {
      throw new Error('MiniMax returned empty response');
    }

    // Strip <think> reasoning blocks (MiniMax M2.7+ reasoning models)
    text = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    text = text.replace(/<think>[\s\S]*/g, '').trim();

    this._lastErrors.minimax = null;
    return text;
  }

  // ─── Tool-Calling Completion (Historian Agent) ────────────────────

  /**
   * Send a full message array with tool definitions to Z.ai.
   * Returns the raw response including tool_calls if any.
   * Used by the historian agent for its tool-calling loop.
   *
   * @param {Array} messages - Full message array [{role, content, tool_call_id?}]
   * @param {Array} tools - OpenAI-format tool definitions
   * @param {object} options - {model, maxTokens, temperature, provider}
   * @returns {object} {content, toolCalls, finishReason, usage}
   */
  async completeWithTools(messages, tools, options = {}) {
    return this._withRetry(() => this._completeWithToolsOnce(messages, tools, options), 3);
  }

  async _completeWithToolsOnce(messages, tools, options = {}) {
    const provider = options.provider || this._provider;
    const model = options.model || this._model;

    if (provider !== 'zai') {
      throw new Error('Tool calling is only supported with the Z.ai provider');
    }

    const apiKey = process.env.ZAI_API_KEY;
    if (!apiKey) {
      const err = new Error('ZAI_API_KEY environment variable is not set');
      err.statusCode = 401;
      throw err;
    }

    const temperature = options.temperature !== undefined ? options.temperature : 0.7;

    const body = {
      model,
      messages,
      temperature,
      max_tokens: options.maxTokens || 4096,
    };

    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    const bodyStr = JSON.stringify(body);
    console.log('[AIClient] completeWithTools request: model=' + model + ' messages=' + messages.length + ' tools=' + (tools ? tools.length : 0) + ' bodySize=' + bodyStr.length);

    let response;
    try {
      response = await fetch(`${PROVIDERS.zai.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
          'Connection': 'keep-alive',
        },
        body: bodyStr,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 2),
        keepalive: true,
      });
    } catch (fetchErr) {
      console.error('[AIClient] completeWithTools FETCH FAILED:', fetchErr.message);
      // Retry once with fresh connection
      try {
        response = await fetch(`${PROVIDERS.zai.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: bodyStr,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 2),
        });
      } catch (retryErr) {
        const err = new Error(`Z.AI network error: ${retryErr.message}`);
        err.code = retryErr.code || retryErr.name;
        throw err;
      }
    }

    const responseBody = await response.json();

    if (!response.ok) {
      const errMsg = responseBody?.error?.message || responseBody?.message || `HTTP ${response.status}`;
      const err = new Error(`Z.AI error (${response.status}): ${errMsg}`);
      err.statusCode = response.status;
      throw err;
    }

    const choice = responseBody?.choices?.[0];
    if (!choice) {
      throw new Error('Z.AI returned empty choices');
    }

    const message = choice.message || {};
    const toolCalls = (message.tool_calls || []).map(tc => ({
      id: tc.id,
      name: tc.function?.name,
      arguments: tc.function?.arguments,
    }));

    return {
      content: message.content || null,
      toolCalls,
      finishReason: choice.finish_reason,
      usage: responseBody.usage || null,
      rawMessage: message,
    };
  }

  /**
   * Stream a tool-calling completion. Returns an async generator of chunks.
   * Each chunk: {type: 'content'|'tool_call'|'done', data: ...}
   */
  async *streamWithTools(messages, tools, options = {}) {
    const provider = options.provider || this._provider;
    const model = options.model || this._model;

    if (provider !== 'zai') {
      throw new Error('Streaming tool calls only supported with Z.ai');
    }

    const apiKey = process.env.ZAI_API_KEY;
    if (!apiKey) throw new Error('ZAI_API_KEY not set');

    const body = {
      model,
      messages,
      temperature: options.temperature !== undefined ? options.temperature : 0.7,
      stream: true,
      max_tokens: options.maxTokens || 4096,
    };

    if (tools && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    const response = await fetch(`${PROVIDERS.zai.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 3),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Z.AI streaming error (${response.status}): ${text}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let contentAccum = '';
    let toolCallAccum = {};

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const payload = trimmed.slice(6);
          if (payload === '[DONE]') {
            yield { type: 'done', content: contentAccum, toolCalls: Object.values(toolCallAccum) };
            return;
          }

          let chunk;
          try { chunk = JSON.parse(payload); } catch (_) { continue; }

          const delta = chunk?.choices?.[0]?.delta;
          if (!delta) continue;

          // Content streaming
          if (delta.content) {
            contentAccum += delta.content;
            yield { type: 'content', data: delta.content };
          }

          // Tool call streaming
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index || 0;
              if (!toolCallAccum[idx]) {
                toolCallAccum[idx] = { id: tc.id || '', name: '', arguments: '' };
              }
              if (tc.id) toolCallAccum[idx].id = tc.id;
              if (tc.function?.name) toolCallAccum[idx].name += tc.function.name;
              if (tc.function?.arguments) toolCallAccum[idx].arguments += tc.function.arguments;
            }
          }

          const finishReason = chunk?.choices?.[0]?.finish_reason;
          if (finishReason === 'tool_calls') {
            const calls = Object.values(toolCallAccum).map(tc => ({
              id: tc.id,
              name: tc.name,
              arguments: tc.arguments,
            }));
            yield { type: 'tool_calls', data: calls };
            toolCallAccum = {};
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  // ─── Provider Status ─────────────────────────────────────────────────

  getProviderStatus() {
    const zaiConfigured = !!process.env.ZAI_API_KEY;
    const minimaxConfigured = !!process.env.MINIMAX_API_KEY;

    return {
      minimax: {
        configured: minimaxConfigured,
        lastError: this._lastErrors.minimax,
        authType: 'apikey',
        authSource: minimaxConfigured ? 'env (MINIMAX_API_KEY)' : 'none',
      },
      zai: {
        configured: zaiConfigured,
        lastError: this._lastErrors.zai,
        authType: 'apikey',
        authSource: zaiConfigured ? 'env (ZAI_API_KEY)' : 'none',
      },
    };
  }

  // ─── Test Connection ─────────────────────────────────────────────────

  async testConnection(provider, model) {
    const start = Date.now();
    const testModel = model || PROVIDERS[provider]?.defaultModel;

    try {
      await this.complete('Respond with the single word: ok', {
        provider,
        model: testModel,
        maxTokens: 8,
        temperature: 0,
        systemPrompt: 'Respond with only the word "ok".',
      });

      return { ok: true, error: null, latencyMs: Date.now() - start, model: testModel };
    } catch (err) {
      return { ok: false, error: err.message, latencyMs: Date.now() - start, model: testModel };
    }
  }

  // ─── Retry Logic ─────────────────────────────────────────────────────

  _classifyError(error, statusCode) {
    const code = statusCode || error.statusCode;
    const networkCodes = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'];

    if (code === 401 || code === 403) return { category: 'auth', retryable: false };
    if (code === 402) return { category: 'billing', retryable: false };
    if (code === 429) return { category: 'rate_limit', retryable: true };
    if (code >= 500 && code < 600) return { category: 'server_error', retryable: true };

    const errCode = error.code || '';
    if (networkCodes.includes(errCode) || error.name === 'TimeoutError') {
      return { category: 'network', retryable: true };
    }

    return { category: 'unknown', retryable: true };
  }

  async _withRetry(fn, maxRetries = 2) {
    let lastError;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err;
        const classification = this._classifyError(err, err.statusCode);

        if (!classification.retryable || attempt === maxRetries) throw err;

        // Longer backoff for rate limits
        const isRateLimit = classification.category === 'rate_limit';
        const baseDelay = isRateLimit
          ? Math.min(5000 * Math.pow(2, attempt), 30000)
          : Math.min(RETRY_BASE_DELAY_MS * Math.pow(RETRY_BACKOFF_MULTIPLIER, attempt), RETRY_MAX_DELAY_MS);
        const jitter = 0.5 + Math.random() * 0.5;
        const delay = Math.round(baseDelay * jitter);

        console.error(
          `[AIClient] Attempt ${attempt + 1} failed (${classification.category}), retrying in ${delay}ms...`
        );

        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    throw lastError;
  }
}

module.exports = AIClient;
