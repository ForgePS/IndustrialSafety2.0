import { createCipheriv, createECDH, createHash, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto'

/**
 * Field slice F8b: one web push request, made with Node's own crypto. The message is encrypted for one browser
 * (RFC 8291, aes128gcm), and signed with this server's key pair so the push service knows who sends it (VAPID,
 * RFC 8292). Pure: no "@/" imports. The rules tests check it against RFC 8291's published example.
 */

export type PushKeys = { publicKey: string; privateKey: string; subject: string }

const decode = (value: string) => Buffer.from(value, 'base64url')

/**
 * The key pair from the environment, or null when push is off: a value is missing, or the two keys aren't a pair (which
 * would let people turn it on and then receive nothing).
 */
export const pushKeys = (env: Record<string, string | undefined> = process.env): PushKeys | null => {
  const publicKey = (env.FORGE_PUSH_PUBLIC_KEY || '').trim()
  const privateKey = (env.FORGE_PUSH_PRIVATE_KEY || '').trim()
  const subject = (env.FORGE_PUSH_SUBJECT || '').trim()

  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(privateKey) || !/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/\S+)$/.test(subject)) return null

  try {
    const curve = createECDH('prime256v1')

    curve.setPrivateKey(decode(privateKey))

    return curve.getPublicKey('base64url') === publicKey ? { publicKey, privateKey, subject } : null
  } catch {
    return null
  }
}

/** The body of a push request: the message, readable only by the browser that made the subscription. */
export const encryptPush = (message: string, to: { p256dh: string; auth: string }, given?: { salt: Buffer; privateKey: Buffer }) => {
  const theirs = decode(to.p256dh)
  const curve = createECDH('prime256v1')

  if (given) curve.setPrivateKey(given.privateKey)
  else curve.generateKeys()

  const ours = curve.getPublicKey()
  const salt = given?.salt || randomBytes(16)
  const derive = (key: Buffer, from: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', key, from, info, length))
  const secret = derive(curve.computeSecret(theirs), decode(to.auth), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32)
  const cipher = createCipheriv('aes-128-gcm', derive(secret, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), derive(secret, salt, Buffer.from('Content-Encoding: nonce\0'), 12))
  const size = Buffer.alloc(4)

  size.writeUInt32BE(4096)

  // One record; the 2 marks it as the last.
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, cipher.update(message, 'utf8'), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
}

/** Says who is sending, to one push service, for 12 hours. */
export const vapidHeader = (keys: PushKeys, origin: string, now = Date.now()) => {
  const point = decode(keys.publicKey)
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } })
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })}`

  return `vapid t=${claims}.${sign('sha256', Buffer.from(claims), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}, k=${keys.publicKey}`
}

export type PushRequest = { url: string; headers: Record<string, string>; body: Buffer }

/** `topic`: a newer message replaces one with the same topic that the phone hasn't collected yet. */
export const pushRequest = (
  keys: PushKeys,
  to: { endpoint: string; p256dh: string; auth: string },
  message: { text: string; topic: string; urgency: 'high' | 'normal' | 'low'; ttlSeconds: number }
): PushRequest => ({
  url: to.endpoint,
  headers: {
    Authorization: vapidHeader(keys, new URL(to.endpoint).origin),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(Math.max(0, Math.floor(message.ttlSeconds))),
    Topic: createHash('sha256').update(message.topic).digest('base64url').slice(0, 32),
    Urgency: message.urgency
  },
  body: encryptPush(message.text, to)
})
