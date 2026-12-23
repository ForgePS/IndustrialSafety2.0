/**
 * One long-lived psql in the local database container, read from synchronously. Starting `docker exec` for every query
 * takes about 0.3 seconds, and the copy tool makes over a hundred, so its end-to-end test spent most of its time there.
 * Only for reading a database whose psql runs in a container: scripts, and every real connection (psql on this machine),
 * don't use it.
 *
 *   const read = openDockerPsql({ container, database, pgOptions })     // as postgres
 *   const read = openDockerPsql({ container, connection, pgOptions })   // a resolved { url, password } (connection.cjs)
 *   read('select 1') // '1'
 */
const { Worker, isMainThread, parentPort, workerData, receiveMessageOnPort, MessageChannel } = require('worker_threads')

if (!isMainThread && workerData?.dockerPsql) {
  const { spawn } = require('child_process')
  const { container, database, connection, pgOptions, signal, port } = workerData
  const flag = new Int32Array(signal)
  const child = spawn(
    'docker',
    ['exec', '-i', '-e', 'PGOPTIONS', '-e', 'PGPASSWORD', container, 'psql', ...(connection ? [connection.url] : ['-U', 'postgres', ...(database ? ['-d', database] : [])]), '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'],
    { env: { ...process.env, PGOPTIONS: pgOptions, PGPASSWORD: connection?.password || process.env.PGPASSWORD || '' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
  )
  let chunks = []
  let tail = ''
  let errors = ''
  let marker = null
  let ended = false
  const answer = message => {
    marker = null
    chunks = []
    tail = ''
    port.postMessage(message)
    Atomics.store(flag, 0, 1)
    Atomics.notify(flag, 0)
  }

  child.stdin.on('error', () => {})
  child.stderr.setEncoding('utf8').on('data', chunk => (errors += chunk))
  child.stdout.setEncoding('utf8').on('data', chunk => {
    chunks.push(chunk)
    tail = (tail + chunk).slice(-200)
    if (marker && tail.endsWith(`${marker}\n`)) answer({ output: chunks.join('').slice(0, -(marker.length + 1)) })
  })
  // psql stops at the first error (ON_ERROR_STOP), or never started: whoever is waiting, or asks next, gets the reason.
  const stop = reason => {
    if (ended) return
    ended = true
    errors = errors || reason
    if (marker) answer({ error: errors })
  }

  child.on('error', error => stop(error.message))
  child.on('close', code => stop(`psql ended with code ${code}`))
  port.on('message', message => {
    marker = message.marker
    if (ended) return answer({ error: errors })
    child.stdin.write(`${message.sql}\n;\n\\echo ${marker}\n`)
  })
  parentPort.on('message', () => child.stdin.end())
}

const openSession = ({ container, database, connection, pgOptions }) => {
  const signal = new SharedArrayBuffer(4)
  const flag = new Int32Array(signal)
  const { port1, port2 } = new MessageChannel()
  const worker = new Worker(__filename, { workerData: { dockerPsql: true, container, database, connection, pgOptions, signal, port: port2 }, transferList: [port2] })
  let count = 0

  // Neither keeps the program running once its work is done; psql ends when its input closes.
  worker.unref()
  port1.unref()

  return sql => {
    Atomics.store(flag, 0, 0)
    port1.postMessage({ sql, marker: `__forge_done_${process.pid}_${(count += 1)}__` })
    Atomics.wait(flag, 0, 0)
    const { message } = receiveMessageOnPort(port1)

    return message
  }
}

/** The reader. psql ends at an error, so the query after one starts a new session. */
const openDockerPsql = ({ container, database, connection, pgOptions = '' }) => {
  let ask = null

  return sql => {
    ask = ask || openSession({ container, database, connection, pgOptions })
    const message = ask(sql)

    if (message.error === undefined) return message.output
    ask = null
    throw new Error(`Query failed: ${message.error.trim()}`)
  }
}

module.exports = { openDockerPsql }
