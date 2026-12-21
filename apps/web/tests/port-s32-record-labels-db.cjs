/**
 * Port slice 32c (Labels & Printing: printing from records): database contract checks for print batches. A batch
 * counts its jobs as they finish and its status follows (waiting, printing, printed, partly printed, failed,
 * cancelled); stop on failure cancels the labels not collected yet, with an event each; a job's batch, place and
 * record don't change; deleting a batch keeps its jobs (finished ones included); no direct access for signed-in users.
 * Run: node apps/web/tests/port-s32-record-labels-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const TAG = `DBS32C-${Date.now().toString().slice(-7)}`

const psql = sql =>
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()

const fails = (sql, pattern) => {
  try {
    psql(sql)
  } catch (error) {
    assert.match(String(error.stderr || error.message), pattern)

    return
  }

  assert.fail('expected the statement to be refused: ' + sql.slice(0, 80))
}

const batch = (id, field = 'status') => psql(`select ${field} from public.forge_print_batches where id = '${id}';`)
const jobs = (batchId, where, set) => psql(`update public.forge_print_jobs set ${set} where batch_id = '${batchId}' and ${where};`)

function main() {
  const bridge = psql(`insert into public.forge_printer_bridges (organization_id, name, device_id) values ('${ORG}', '${TAG} bridge', '${TAG}') returning id;`)
  const printer = psql(
    `insert into public.forge_printers (organization_id, bridge_id, device_identifier, name, enabled) values ('${ORG}', '${bridge}', 'P', '${TAG} printer', true) returning id;`
  )
  const newBatch = (name, stop) =>
    psql(
      `insert into public.forge_print_batches (organization_id, printer_id, name, stop_on_fail) values ('${ORG}', '${printer}', '${TAG} ${name}', ${stop}) returning id;`
    )
  const addJobs = (batchId, count) =>
    psql(
      `insert into public.forge_print_jobs (organization_id, printer_id, bridge_id, label_name, width_in, height_in, dpi, batch_id, batch_index, record_type)
       select '${ORG}', '${printer}', '${bridge}', '${TAG} ' || i, 2, 1, 300, '${batchId}', i, 'equipment' from generate_series(1, ${count}) i;`
    )

  try {
    const goOn = newBatch('go on', false)
    const stop = newBatch('stop', true)

    addJobs(goOn, 3)
    addJobs(stop, 3)
    assert.equal(batch(goOn, "status || ' ' || total_jobs"), 'QUEUED 3')
    jobs(goOn, 'batch_index = 1', "status = 'PRINTING'")
    assert.equal(batch(goOn), 'PRINTING')
    jobs(goOn, 'batch_index = 1', "status = 'FAILED', error_message = 'Out of labels'")
    jobs(goOn, 'batch_index > 1', "status = 'COMPLETED'")
    assert.equal(batch(goOn, "status || ' ' || completed_jobs || ' ' || failed_jobs || ' ' || (finished_at is not null)"), 'PARTIAL 2 1 true')
    console.log('ok - counts and a partly printed batch')

    jobs(stop, 'batch_index = 1', "status = 'FAILED'")
    assert.equal(batch(stop, "status || ' ' || failed_jobs || ' ' || cancelled_jobs"), 'FAILED 1 2')
    assert.equal(
      psql(`select count(*) from public.forge_print_job_events e join public.forge_print_jobs j on j.id = e.job_id where j.batch_id = '${stop}' and e.event = 'job.cancelled';`),
      '2'
    )
    console.log('ok - stop on failure cancels the rest')

    const done = newBatch('done', false)

    addJobs(done, 2)
    jobs(done, 'true', "status = 'COMPLETED'")
    assert.equal(batch(done), 'COMPLETED')
    const cancelled = newBatch('cancelled', false)

    addJobs(cancelled, 2)
    jobs(cancelled, 'true', "status = 'CANCELLED'")
    assert.equal(batch(cancelled), 'CANCELLED')
    console.log('ok - printed and cancelled batches')

    fails(`update public.forge_print_jobs set batch_index = 9 where batch_id = '${goOn}' and batch_index = 2;`, /don.t change|finished/)
    const open = newBatch('open', false)

    addJobs(open, 1)
    fails(`update public.forge_print_jobs set batch_id = '${goOn}' where batch_id = '${open}';`, /stays in its batch/)
    fails(`update public.forge_print_jobs set record_type = 'other' where batch_id = '${open}';`, /don.t change/)
    console.log('ok - a job keeps its batch, place and record')

    psql(`delete from public.forge_print_batches where id in ('${goOn}', '${open}');`)
    assert.equal(psql(`select count(*) from public.forge_print_jobs where label_name like '${TAG}%' and batch_id is null;`), '4')
    console.log('ok - deleting a batch keeps its jobs')

    assert.equal(psql(`select has_table_privilege('authenticated', 'public.forge_print_batches', 'select')::text;`), 'false')
    assert.equal(psql(`select has_table_privilege('anon', 'public.forge_print_batches', 'select')::text;`), 'false')
    assert.equal(psql(`select relrowsecurity::text from pg_class where oid = 'public.forge_print_batches'::regclass;`), 'true')
    console.log('ok - no direct access')
  } finally {
    psql(
      `delete from public.forge_print_jobs where organization_id = '${ORG}' and label_name like '${TAG}%';
       delete from public.forge_print_batches where organization_id = '${ORG}' and name like '${TAG}%';
       delete from public.forge_printer_bridges where organization_id = '${ORG}' and name like '${TAG}%';`
    )
  }

  console.log('\nport-s32 record labels database checks passed')
}

main()
