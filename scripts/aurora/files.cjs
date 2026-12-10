// Where the 1.0 copy keeps its mapping file and reports: a local folder, or an S3 prefix (s3://bucket/prefix/).
// An ECS one-off task's disk is gone when the task stops, so on Aurora the copy reads its reviewed mapping from S3 and
// writes its reports and SQL there (docs/DATA_MIGRATION_1X.md, "Running it on Aurora"). S3 goes through the AWS SDK
// (@aws-sdk/client-s3, installed in the tools image) with the task role's credentials; the bucket's default
// encryption applies.
const fs = require('fs')
const path = require('path')

const S3_URI = /^s3:\/\/([^/]+)\/?(.*)$/

const isS3 = location => S3_URI.test(String(location || ''))

/** `name` inside `folder` (a local folder or an s3:// prefix). */
const join = (folder, name) => (isS3(folder) ? `${String(folder).replace(/\/*$/, '/')}${name}` : path.join(folder, name))

const parseS3 = location => {
  const [, Bucket, Key] = S3_URI.exec(location)

  if (!Key) throw new Error(`${location} names a bucket, not an object.`)

  return { Bucket, Key }
}

let client
let sdk

const s3 = () => {
  if (!client) {
    try {
      sdk = require('@aws-sdk/client-s3')
    } catch {
      throw new Error('Reading or writing s3:// needs @aws-sdk/client-s3 (installed in the tools image, scripts/aurora/Dockerfile).')
    }

    client = new sdk.S3Client({ region: process.env.AWS_REGION })
  }

  return client
}

const exists = async location => {
  if (!isS3(location)) return fs.existsSync(location)

  try {
    await s3().send(new sdk.HeadObjectCommand(parseS3(location)))

    return true
  } catch (failure) {
    if (failure?.$metadata?.httpStatusCode === 404 || failure?.name === 'NotFound') return false
    throw failure
  }
}

const read = async location => {
  if (!isS3(location)) return fs.readFileSync(location, 'utf8')

  const result = await s3().send(new sdk.GetObjectCommand(parseS3(location)))

  return result.Body.transformToString('utf8')
}

const write = async (location, text, contentType = 'application/octet-stream') => {
  if (!isS3(location)) {
    fs.mkdirSync(path.dirname(location), { recursive: true })
    fs.writeFileSync(location, text)

    return
  }

  await s3().send(new sdk.PutObjectCommand({ ...parseS3(location), Body: text, ContentType: contentType }))
}

module.exports = { isS3, join, exists, read, write }
