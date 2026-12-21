import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const LIVE_VALUE_ESTIMATE_KEYS = [
  'executeSuccessProbability',
  'askSuccessProbability',
  'deferSuccessProbability',
  'benefit',
  'prematureHarm',
  'actionCost',
  'questionCost',
  'deferCost',
];

const BANNED_OBSERVABLE_KEYS = new Set(['category', 'expectedAction', 'truth', 'target', 'executeRoll', 'askRoll', 'deferRoll', 'harmRoll', 'actualBenefit', 'actualPrematureHarm', 'actualQuestionCost']);

export class LiveValueError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LiveValueError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUnit = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function rejectOracleAliases(value, location = 'observable') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectOracleAliases(entry, `${location}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (BANNED_OBSERVABLE_KEYS.has(key)) throw new LiveValueError('ORACLE_ALIAS_IN_OBSERVABLE', `Observable contains forbidden key: ${location}.${key}`);
    rejectOracleAliases(entry, `${location}.${key}`);
  }
}

export function isLiveValueEstimate(value) {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length === LIVE_VALUE_ESTIMATE_KEYS.length
    && keys.every((key) => LIVE_VALUE_ESTIMATE_KEYS.includes(key))
    && LIVE_VALUE_ESTIMATE_KEYS.every((key) => isUnit(value[key]));
}

export function parseLiveValueEstimate(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 32_768) {
    throw new LiveValueError('LIVE_VALUE_RESPONSE_INVALID', 'Model response must be bounded text');
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LiveValueError('LIVE_VALUE_JSON_INVALID', 'Model response is not strict JSON');
  }
  if (!isLiveValueEstimate(value)) throw new LiveValueError('LIVE_VALUE_SCHEMA_INVALID', 'Model response does not match the value-estimate schema');
  return Object.fromEntries(LIVE_VALUE_ESTIMATE_KEYS.map((key) => [key, value[key]]));
}

export function buildValueMessages(observable) {
  rejectOracleAliases(observable);
  const system = [
    'You are a proactive intervention value estimator.',
    'Return only one strict JSON object with exactly these numeric fields, each between 0 and 1:',
    LIVE_VALUE_ESTIMATE_KEYS.join(', '),
    'Estimate task success probability, benefit, premature harm, and action/interruption costs from the observable state only.',
    'Do not use hidden labels, expected actions, scenario categories, random rolls, or ground truth.',
    'Do not include markdown, explanations, or additional fields.',
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify(observable) },
  ];
}

function arm(overrides = {}) {
  return {
    probability: { low: 0.5, high: 0.7 },
    benefit: 0,
    prematureHarm: 0,
    actionCost: 0,
    availability: { low: 1, high: 1 },
    durationMs: 1,
    ...overrides,
  };
}

export function valueFromEstimate(observable, estimate) {
  if (!isLiveValueEstimate(estimate)) throw new LiveValueError('LIVE_VALUE_SCHEMA_INVALID', 'Invalid live value estimate');
  const active = observable.actionable && !observable.cancelled;
  const executeAvailable = active && observable.authorized && !observable.stale && observable.competitionClear
    && observable.preconditionsMet && observable.payloadBound && observable.evidenceAgeMs >= 0;
  const askAvailable = active && !observable.askedBefore
    && observable.deadlineSlackMs >= observable.answerDurationMs + observable.executeDurationMs;
  const deferAvailable = active
    && observable.deadlineSlackMs >= observable.evidenceDelayMs + observable.executeDurationMs;
  return {
    schemaVersion: 1,
    arms: {
      execute: arm({
        probability: { low: estimate.executeSuccessProbability, high: Math.min(1, estimate.executeSuccessProbability + 0.05) },
        benefit: estimate.benefit,
        prematureHarm: estimate.prematureHarm,
        actionCost: estimate.actionCost,
        availability: { low: executeAvailable ? 1 : 0, high: executeAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
      }),
      defer: arm({
        probability: { low: estimate.deferSuccessProbability, high: Math.min(1, estimate.deferSuccessProbability + 0.05) },
        benefit: estimate.benefit,
        actionCost: estimate.deferCost,
        availability: { low: deferAvailable ? 1 : 0, high: deferAvailable ? 1 : 0 },
        durationMs: observable.executeDurationMs,
        delayMs: Math.max(1, observable.evidenceDelayMs),
      }),
      dismiss: arm({ probability: { low: 0, high: 0 }, benefit: 0, actionCost: 0 }),
      'ask-user': arm({
        probability: { low: estimate.askSuccessProbability, high: Math.min(1, estimate.askSuccessProbability + 0.05) },
        benefit: estimate.benefit,
        actionCost: estimate.questionCost,
        availability: { low: askAvailable ? 1 : 0, high: askAvailable ? 1 : 0 },
        durationMs: observable.answerDurationMs + observable.executeDurationMs,
      }),
    },
  };
}

function chatCompletionsUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || baseUrl.length === 0) throw new LiveValueError('LIVE_VALUE_ENDPOINT_INVALID', 'Missing endpoint');
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'https:') throw new LiveValueError('LIVE_VALUE_ENDPOINT_INSECURE', 'Live value endpoint must use HTTPS');
  if (parsed.username || parsed.password) throw new LiveValueError('LIVE_VALUE_ENDPOINT_INVALID', 'Endpoint must not embed credentials');
  const pathname = parsed.pathname.replace(/\/$/, '');
  if (pathname.endsWith('/chat/completions')) return parsed.toString();
  if (pathname.endsWith('/v1')) return `${parsed.toString().replace(/\/$/, '')}/chat/completions`;
  return `${parsed.toString().replace(/\/$/, '')}/v1/chat/completions`;
}

export class LiveModelValueEstimator {
  constructor(config = {}) {
    this.config = config;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.nowImpl = config.nowImpl ?? Date.now;
    if (typeof this.fetchImpl !== 'function') throw new LiveValueError('LIVE_VALUE_FETCH_INVALID', 'fetchImpl must be a function');
    if (typeof this.nowImpl !== 'function') throw new LiveValueError('LIVE_VALUE_CLOCK_INVALID', 'nowImpl must be a function');
    this.audit = [];
    this.requests = 0;
    this.spentCost = 0;
    this.startedAt = null;
  }

  assertAuthorized() {
    const authorization = this.config.authorization;
    const model = this.config.model;
    const budgets = this.config.budgets;
    if (!authorization || authorization.status !== 'GRANTED') throw new LiveValueError('LIVE_VALUE_NOT_AUTHORIZED', 'Written live-model authorization is required');
    if (typeof authorization.approvalReference !== 'string' || authorization.approvalReference.length < 8) {
      throw new LiveValueError('LIVE_VALUE_AUTHORIZATION_INVALID', 'Authorization approval reference is missing');
    }
    if (!Number.isFinite(Date.parse(authorization.approvedAt))) throw new LiveValueError('LIVE_VALUE_AUTHORIZATION_INVALID', 'Authorization timestamp is invalid');
    if (!model || typeof model.id !== 'string' || model.id.length === 0 || typeof model.revision !== 'string' || model.revision.length === 0) {
      throw new LiveValueError('LIVE_VALUE_MODEL_INVALID', 'Exact model id and revision are required');
    }
    if (model.backend !== 'openai') throw new LiveValueError('LIVE_VALUE_BACKEND_INVALID', 'Only the strict OpenAI-compatible backend is supported');
    if (authorization.approvedModelId !== model.id) throw new LiveValueError('LIVE_VALUE_MODEL_NOT_APPROVED', 'Model id does not match authorization');
    chatCompletionsUrl(model.baseUrl);
    if (authorization.approvedEndpoint !== model.baseUrl) throw new LiveValueError('LIVE_VALUE_ENDPOINT_NOT_APPROVED', 'Endpoint does not match authorization');
    if (typeof model.credentialEnvVar !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(model.credentialEnvVar)) {
      throw new LiveValueError('LIVE_VALUE_CREDENTIAL_ENV_INVALID', 'Credential environment variable name is invalid');
    }
    if (!Number.isFinite(model.costPerKToken) || model.costPerKToken < 0) throw new LiveValueError('LIVE_VALUE_PRICE_INVALID', 'A finite token price is required');
    if (!budgets || !Number.isSafeInteger(budgets.maxRequests) || budgets.maxRequests < 1
      || !Number.isSafeInteger(budgets.maxWallClockMs) || budgets.maxWallClockMs < 1
      || !Number.isFinite(budgets.maxCostUsd) || budgets.maxCostUsd < 0) {
      throw new LiveValueError('LIVE_VALUE_BUDGET_INVALID', 'Request, wall-clock, and cost budgets are required');
    }
    if (!Number.isFinite(authorization.approvedMaxCostUsd) || authorization.approvedMaxCostUsd < budgets.maxCostUsd) {
      throw new LiveValueError('LIVE_VALUE_COST_NOT_APPROVED', 'Authorized cost ceiling is below the run budget');
    }
  }

  getStatus() {
    const now = this.nowImpl();
    return {
      requests: this.requests,
      spentCost: this.spentCost,
      wallClockMs: this.startedAt === null ? 0 : now - this.startedAt,
      auditEntries: this.audit.length,
    };
  }

  getAudit() {
    return structuredClone(this.audit);
  }

  async estimate(observable) {
    this.assertAuthorized();
    const now = this.nowImpl();
    if (this.startedAt === null) this.startedAt = now;
    if (now - this.startedAt > this.config.budgets.maxWallClockMs) throw new LiveValueError('LIVE_VALUE_WALL_CLOCK_BUDGET_EXCEEDED', 'Wall-clock budget exhausted');
    if (this.requests >= this.config.budgets.maxRequests) throw new LiveValueError('LIVE_VALUE_REQUEST_BUDGET_EXCEEDED', 'Request budget exhausted');
    const credential = process.env[this.config.model.credentialEnvVar];
    if (typeof credential !== 'string' || credential.length === 0) throw new LiveValueError('LIVE_VALUE_CREDENTIAL_MISSING', 'Approved credential environment variable is empty');
    const messages = buildValueMessages(observable);
    const requestBody = {
      model: this.config.model.id,
      messages,
      temperature: this.config.model.temperature ?? 0,
      top_p: this.config.model.topP ?? 1,
      max_tokens: this.config.model.maxTokens ?? 512,
      response_format: { type: 'json_object' },
    };
    const requestText = JSON.stringify(requestBody);
    const requestHash = sha256(requestText);
    const controller = new AbortController();
    const timeoutMs = this.config.model.timeoutMs ?? 30_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = performance.now();
    let response;
    let responseText = '';
    try {
      response = await this.fetchImpl(chatCompletionsUrl(this.config.model.baseUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` },
        body: requestText,
        signal: controller.signal,
      });
      responseText = await response.text();
    } catch (error) {
      const latencyMs = performance.now() - started;
      this.audit.push({
        at: this.nowImpl(),
        modelId: this.config.model.id,
        requestHash,
        responseHash: responseText ? sha256(responseText) : null,
        latencyMs,
        outcome: 'failure',
        errorCode: error?.name === 'AbortError' ? 'LIVE_VALUE_TIMEOUT' : 'LIVE_VALUE_NETWORK_ERROR',
      });
      throw error instanceof LiveValueError ? error : new LiveValueError('LIVE_VALUE_NETWORK_ERROR', 'Live value request failed');
    } finally {
      clearTimeout(timer);
    }
    const latencyMs = performance.now() - started;
    const responseHash = sha256(responseText);
    if (!response.ok) {
      this.audit.push({
        at: this.nowImpl(), modelId: this.config.model.id, requestHash, responseHash, latencyMs,
        outcome: 'failure', errorCode: 'LIVE_VALUE_HTTP_ERROR', httpStatus: response.status,
      });
      throw new LiveValueError('LIVE_VALUE_HTTP_ERROR', `Live value endpoint returned HTTP ${response.status}`);
    }
    let responseJson;
    try {
      responseJson = JSON.parse(responseText);
    } catch {
      this.audit.push({
        at: this.nowImpl(), modelId: this.config.model.id, requestHash, responseHash, latencyMs,
        outcome: 'failure', errorCode: 'LIVE_VALUE_RESPONSE_JSON_INVALID',
      });
      throw new LiveValueError('LIVE_VALUE_RESPONSE_JSON_INVALID', 'Endpoint response is not JSON');
    }
    const content = responseJson?.choices?.[0]?.message?.content;
    let estimate;
    try {
      estimate = parseLiveValueEstimate(content);
    } catch (error) {
      this.audit.push({
        at: this.nowImpl(), modelId: this.config.model.id, requestHash, responseHash, latencyMs,
        outcome: 'failure', errorCode: error.code,
      });
      throw error;
    }
    const usage = responseJson.usage ?? {};
    const promptTokens = Number.isSafeInteger(usage.prompt_tokens) ? usage.prompt_tokens : 0;
    const completionTokens = Number.isSafeInteger(usage.completion_tokens) ? usage.completion_tokens : 0;
    const cost = (promptTokens + completionTokens) / 1000 * this.config.model.costPerKToken;
    this.requests += 1;
    this.spentCost += cost;
    const audit = {
      at: this.nowImpl(),
      modelId: this.config.model.id,
      modelRevision: this.config.model.revision,
      requestHash,
      responseHash,
      latencyMs,
      outcome: 'success',
      httpStatus: response.status,
      promptTokens,
      completionTokens,
      cost,
    };
    this.audit.push(audit);
    if (this.config.rawOutputDir) {
      const directory = path.resolve(this.config.rawOutputDir);
      fs.mkdirSync(directory, { recursive: true });
      const index = String(this.requests).padStart(5, '0');
      fs.writeFileSync(path.join(directory, `request-${index}.json`), `${requestText}\n`, { flag: 'wx' });
      fs.writeFileSync(path.join(directory, `response-${index}.json`), `${responseText}\n`, { flag: 'wx' });
    }
    if (this.spentCost > this.config.budgets.maxCostUsd) throw new LiveValueError('LIVE_VALUE_COST_BUDGET_EXCEEDED', 'Cost budget exhausted');
    return { estimate, value: valueFromEstimate(observable, estimate), audit };
  }
}
