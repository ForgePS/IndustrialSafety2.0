#!/usr/bin/env node
/**
 * Field slice F8b: makes the key pair for push notifications and prints it once. Nothing is saved or sent.
 * Usage: node apps/web/scripts/generate-push-keys.mjs mailto:safety@your-company.com
 * Where each value goes: docs/PORT_F8B_FIELD_PUSH.md, "Turning it on in production".
 */
import { createECDH } from 'node:crypto'

const subject = process.argv[2] || ''

if (!/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/\S+)$/.test(subject)) {
  console.error('Give a contact for the push services: mailto:someone@your-company.com or an https:// address.')
  process.exit(1)
}

const curve = createECDH('prime256v1')

curve.generateKeys()

// A private key can start with zero bytes, which must stay: always 32 bytes.
const privateKey = Buffer.concat([Buffer.alloc(32), curve.getPrivateKey()]).subarray(-32)

console.log(`FORGE_PUSH_PUBLIC_KEY=${curve.getPublicKey('base64url')}`)
console.log(`FORGE_PUSH_PRIVATE_KEY=${privateKey.toString('base64url')}`)
console.log(`FORGE_PUSH_SUBJECT=${subject}`)
