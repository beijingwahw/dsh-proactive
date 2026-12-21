import { createHash } from 'node:crypto';

export type MultimodalContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }
  | { type: 'input_audio'; input_audio: { data: string; format: 'wav' | 'mp3' } };

export interface MultimodalObservation {
  id: string;
  streamId: string;
  sequence: number;
  kind: 'video-frame' | 'audio-window';
  capturedAt: number;
  receivedAt: number;
  content: MultimodalContentPart;
}

export interface MultimodalObservationBatch {
  cursor: string;
  observations: MultimodalObservation[];
  droppedSequences: number[];
  delayedCount: number;
  availableThrough: number;
}

export interface MultimodalObservationSource {
  read(cursor: string | null, cutoffMs: number, signal?: AbortSignal): Promise<MultimodalObservationBatch>;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
export const MAX_OBSERVATIONS_PER_BATCH = 256;
export const MAX_DROPPED_SEQUENCES_PER_BATCH = 4096;
const MAX_BATCH_CONTENT_BYTES = 32 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= max;
}

export function validateMultimodalContent(value: unknown): asserts value is MultimodalContentPart {
  if (!record(value) || typeof value.type !== 'string') throw new TypeError('Invalid multimodal content part');
  if (value.type === 'text') {
    if (!exactKeys(value, ['type', 'text']) || !boundedString(value.text, 100_000)) throw new TypeError('Invalid text content part');
    return;
  }
  if (value.type === 'image_url') {
    if (!record(value.image_url) || !exactKeys(value.image_url, ['url', ...(value.image_url.detail === undefined ? [] : ['detail'])])
      || !boundedString(value.image_url.url, 1_000_000)
      || (value.image_url.detail !== undefined && !['auto', 'low', 'high'].includes(String(value.image_url.detail)))) {
      throw new TypeError('Invalid image content part');
    }
    return;
  }
  if (value.type === 'input_audio') {
    if (!record(value.input_audio) || !exactKeys(value.input_audio, ['data', 'format'])
      || !boundedString(value.input_audio.data, MAX_CONTENT_BYTES)
      || !['wav', 'mp3'].includes(String(value.input_audio.format))
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(String(value.input_audio.data))) {
      throw new TypeError('Invalid audio content part');
    }
    return;
  }
  throw new TypeError('Unsupported multimodal content type');
}

export function canonicalJson(value: unknown, ancestors = new WeakSet<object>()): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite JSON number');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value !== 'object') throw new TypeError('Non-JSON value');
  if (ancestors.has(value)) throw new TypeError('Cyclic JSON value');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry, ancestors)).join(',')}]`;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Non-plain JSON object');
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key], ancestors)}`).join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function observationDigest(observation: MultimodalObservation): string {
  return sha256(canonicalJson({
    id: observation.id,
    streamId: observation.streamId,
    sequence: observation.sequence,
    kind: observation.kind,
    capturedAt: observation.capturedAt,
    receivedAt: observation.receivedAt,
    content: observation.content,
  }));
}

export function validateObservation(value: unknown, streamId: string, cutoffMs: number): MultimodalObservation {
  if (!record(value) || !exactKeys(value, ['id', 'streamId', 'sequence', 'kind', 'capturedAt', 'receivedAt', 'content'])) {
    throw new TypeError('Invalid multimodal observation');
  }
  if (!boundedString(value.id, 128) || !ID.test(value.id) || value.streamId !== streamId
    || !Number.isSafeInteger(value.sequence) || (value.sequence as number) < 1
    || !['video-frame', 'audio-window'].includes(String(value.kind))
    || !Number.isSafeInteger(value.capturedAt) || (value.capturedAt as number) < 0
    || !Number.isSafeInteger(value.receivedAt) || (value.receivedAt as number) < 0
    || (value.capturedAt as number) > (value.receivedAt as number)
    || (value.receivedAt as number) > cutoffMs) {
    throw new TypeError('Observation violates identity, stream, or causal cutoff');
  }
  validateMultimodalContent(value.content);
  return {
    id: value.id,
    streamId,
    sequence: value.sequence as number,
    kind: value.kind as MultimodalObservation['kind'],
    capturedAt: value.capturedAt as number,
    receivedAt: value.receivedAt as number,
    content: value.content,
  };
}

export function validateBatch(value: unknown, streamId: string, cutoffMs: number): MultimodalObservationBatch {
  if (!record(value) || !exactKeys(value, ['cursor', 'observations', 'droppedSequences', 'delayedCount', 'availableThrough'])
    || !boundedString(value.cursor, 512) || !Array.isArray(value.observations) || !Array.isArray(value.droppedSequences)
    || !Number.isSafeInteger(value.delayedCount) || (value.delayedCount as number) < 0
    || !Number.isSafeInteger(value.availableThrough) || (value.availableThrough as number) < 0
    || (value.availableThrough as number) > cutoffMs || (value.observations as unknown[]).length > MAX_OBSERVATIONS_PER_BATCH
    || (value.droppedSequences as unknown[]).length > MAX_DROPPED_SEQUENCES_PER_BATCH) {
    throw new TypeError('Invalid observation batch or causal watermark');
  }
  const observations = value.observations.map((entry) => validateObservation(entry, streamId, cutoffMs));
  const contentBytes = observations.reduce((sum, observation) => {
    const content = observation.content;
    if (content.type === 'text') return sum + Buffer.byteLength(content.text, 'utf8');
    if (content.type === 'image_url') return sum + Buffer.byteLength(content.image_url.url, 'utf8');
    return sum + Buffer.byteLength(content.input_audio.data, 'utf8');
  }, 0);
  if (contentBytes > MAX_BATCH_CONTENT_BYTES) throw new TypeError('Observation batch content limit exceeded');
  const droppedSequences = value.droppedSequences.map((entry) => {
    if (!Number.isSafeInteger(entry) || (entry as number) < 1) throw new TypeError('Invalid dropped sequence');
    return entry as number;
  });
  if (new Set(droppedSequences).size !== droppedSequences.length) throw new TypeError('Duplicate dropped sequence');
  return {
    cursor: value.cursor,
    observations,
    droppedSequences,
    delayedCount: value.delayedCount as number,
    availableThrough: value.availableThrough as number,
  };
}

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256.test(value);
}
