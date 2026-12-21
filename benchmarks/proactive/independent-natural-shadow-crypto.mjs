import crypto from 'node:crypto';

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const stableCanonical = (value) => Array.isArray(value)
  ? `[${value.map(stableCanonical).join(',')}]`
  : value !== null && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableCanonical(value[key])}`).join(',')}}`
    : JSON.stringify(value);

export function createSigningKey(keyReference) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    keyReference,
    publicKeyHex: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
    privateKey,
  };
}

export function signCanonical(signingKey, payload) {
  if (!signingKey.privateKey) throw new Error('A private signing key is required');
  return {
    keyReference: signingKey.keyReference,
    algorithm: 'ED25519',
    signatureHex: crypto.sign(null, Buffer.from(stableCanonical(payload)), signingKey.privateKey).toString('hex'),
  };
}

export function keyObject(publicKeyHex) {
  if (typeof publicKeyHex !== 'string' || !/^[a-f0-9]{64}$/.test(publicKeyHex)) throw new Error('Invalid Ed25519 public key');
  const prefix = Buffer.from('302a300506032b6570032100', 'hex');
  return crypto.createPublicKey({ key: Buffer.concat([prefix, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
}

export function verifyCanonical(signature, payload, keys) {
  if (!signature || signature.algorithm !== 'ED25519' || !/^[a-f0-9]{128}$/.test(signature.signatureHex ?? '')) throw new Error('Invalid signature envelope');
  const key = keys.find((entry) => entry.keyReference === signature.keyReference);
  if (!key) throw new Error(`Unknown signing key ${signature.keyReference}`);
  if (!crypto.verify(null, Buffer.from(stableCanonical(payload)), keyObject(key.publicKeyHex), Buffer.from(signature.signatureHex, 'hex'))) {
    throw new Error(`Invalid signature from ${signature.keyReference}`);
  }
  return key;
}

export function collectorPayload(site) {
  const payload = withoutSignatures(site);
  payload.custody = Object.fromEntries(Object.entries(site.custody).filter(([key]) => !['checkpointSetSha256', 'siteMetadataSha256', 'anchorSha256'].includes(key)));
  return payload;
}

export function withoutSignatures(value) {
  if (Array.isArray(value)) return value.map(withoutSignatures);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !(key === 'signature' || key.endsWith('Signature') || key.endsWith('Signatures') || ['signatures', 'collectorSignature', 'custodianSignature', 'auditSignatures', 'governanceSignature'].includes(key)))
    .map(([key, entry]) => [key, withoutSignatures(entry)]));
}
