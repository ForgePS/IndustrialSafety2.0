import { createHash, createHmac } from 'node:crypto'

/**
 * Port slice 26: the AWS End User Messaging (Pinpoint SMS Voice v2) SendTextMessage request, signed here with
 * Signature Version 4 so the app doesn't need the AWS SDK. No "@/" imports, so the unit tests can load it.
 * forgeSms.ts sends it.
 */

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value, 'utf8').digest()

/** Signs a POST to "/" with no query string. Returns every header to send except host, which fetch sets itself. */
export const signAwsPost = ({
  service,
  region,
  host,
  headers,
  body,
  credentials,
  now = new Date()
}: {
  service: string
  region: string
  host: string
  headers: Record<string, string>
  body: string
  credentials: AwsCredentials
  now?: Date
}): Record<string, string> => {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const scope = `${amzDate.slice(0, 8)}/${region}/${service}/aws4_request`

  const all: Record<string, string> = {
    host,
    'x-amz-date': amzDate,
    ...(credentials.sessionToken ? { 'x-amz-security-token': credentials.sessionToken } : {}),
    ...Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value.trim().replace(/ +/g, ' ')]))
  }

  const names = Object.keys(all).sort()
  const signedHeaders = names.join(';')
  const canonical = ['POST', '/', '', ...names.map(name => `${name}:${all[name]}`), '', signedHeaders, sha256(body)].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  const key = hmac(hmac(hmac(hmac('AWS4' + credentials.secretAccessKey, amzDate.slice(0, 8)), region), service), 'aws4_request')
  const signature = createHmac('sha256', key).update(toSign, 'utf8').digest('hex')
  const rest = Object.fromEntries(Object.entries(all).filter(([name]) => name !== 'host'))

  return { ...rest, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` }
}

export type SmsSendResult = { ok: boolean; messageId?: string | null; error?: string; retryable?: boolean; optedOut?: boolean }

export type AwsSmsConfig = {
  region: string
  originationIdentity: string
  configurationSetName?: string
  protectConfigurationId?: string
  maxPrice?: string
  dryRun?: boolean
  credentials: AwsCredentials
}

/** The request for one text. ttlSeconds stops AWS and the carrier delivering it after it has expired (AWS allows 5 to 259,200). */
export const awsSmsRequest = (config: AwsSmsConfig, message: { to: string; body: string; ttlSeconds: number }, now = new Date()) => {
  const host = `sms-voice.${config.region}.amazonaws.com`

  const body = JSON.stringify({
    DestinationPhoneNumber: message.to,
    OriginationIdentity: config.originationIdentity,
    MessageBody: message.body.slice(0, 1600),
    MessageType: 'TRANSACTIONAL',
    TimeToLive: Math.min(259_200, Math.max(5, Math.floor(message.ttlSeconds))),
    ...(config.configurationSetName ? { ConfigurationSetName: config.configurationSetName } : {}),
    ...(config.protectConfigurationId ? { ProtectConfigurationId: config.protectConfigurationId } : {}),
    ...(config.maxPrice ? { MaxPrice: config.maxPrice } : {}),
    ...(config.dryRun ? { DryRun: true } : {})
  })

  const headers = signAwsPost({
    service: 'sms-voice',
    region: config.region,
    host,
    headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'PinpointSMSVoiceV2.SendTextMessage' },
    body,
    credentials: config.credentials,
    now
  })

  return { url: `https://${host}/`, headers, body }
}

/**
 * Reads AWS's answer. A number on AWS's opt-out list (the person replied STOP) comes back as a ConflictException with
 * reason DESTINATION_PHONE_NUMBER_OPTED_OUT. Throttling and server errors are retried; anything else isn't.
 */
export const readAwsSmsResponse = (status: number, payload: any, dryRun = false): SmsSendResult => {
  if (status >= 200 && status < 300) {
    const messageId = typeof payload?.MessageId === 'string' && payload.MessageId ? payload.MessageId : null

    // Without an id we can't tell whether it was sent, so it isn't tried again.
    return messageId || dryRun ? { ok: true, messageId: messageId || 'dry-run' } : { ok: false, error: 'AWS returned no message id.', retryable: false }
  }

  const type = String(payload?.__type || payload?.code || '').split('#').pop() || `HTTP ${status}`
  const reason = String(payload?.Reason || payload?.reason || '')
  const detail = String(payload?.message || payload?.Message || '')

  return {
    ok: false,
    optedOut: type === 'ConflictException' && reason === 'DESTINATION_PHONE_NUMBER_OPTED_OUT',
    retryable: status >= 500 || status === 429 || type === 'ThrottlingException',
    error: [type, reason, detail].filter(Boolean).join(': ').slice(0, 500)
  }
}
