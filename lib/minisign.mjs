import { createHash, createPublicKey, verify } from 'node:crypto';
import { isVersion } from './rules.mjs';

function decode(value) {
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.toString('base64') !== value) throw Error('形式が違います');
  return bytes;
}

function lines(value, count) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(decode(value));
  const parts = text.replace(/\r?\n$/, '').split(/\r?\n/);
  if (parts.length !== count || !parts[0].startsWith('untrusted comment: ')) throw Error('形式が違います');
  return parts;
}

export function verifyMinisign({ publicKeyB64, signatureB64, data } = {}) {
  const bad = { ok: false };
  try {
    const key = decode(lines(publicKeyB64, 2)[1]);
    const [, body, line, global] = lines(signatureB64, 4);
    const packet = decode(body);
    const signature = packet.subarray(10);
    const algorithm = packet.subarray(0, 2).toString('latin1');
    if (key.length !== 42 || key.toString('latin1', 0, 2) !== 'Ed' || packet.length !== 74
        || !['ED', 'Ed'].includes(algorithm) || !packet.subarray(2, 10).equals(key.subarray(2, 10))) return bad;
    const match = /^trusted comment: (timestamp:(\d+)\tfile:([^\t\r\n]+)\tversion:([^\t\r\n]+))$/.exec(line);
    if (!match) return bad;
    const [, trustedComment, seconds, file, version] = match;
    const timestamp = Number(seconds);
    if (!Number.isSafeInteger(timestamp) || !isVersion(version)) return bad;
    const publicKey = createPublicKey({
      format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.subarray(10).toString('base64url') },
    });
    const message = algorithm === 'ED' ? createHash('blake2b512').update(data).digest() : data;
    if (!verify(null, message, publicKey, signature)
        || !verify(null, Buffer.concat([signature, Buffer.from(trustedComment)]), publicKey, decode(global))) return bad;
    return { ok: true, trustedComment, timestamp, file, version };
  } catch {
    return bad;
  }
}
