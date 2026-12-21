/**
 * Host half of Session delete.
 *
 * The Harness exposes no session-deletion API: durable Session logs are the
 * audit source of truth, and the supported way to hide one is the Workspace
 * archive set. This plugin adds the one missing capability — physical removal —
 * behind one authenticated Web route:
 *
 * 1. Refuse a Session this process still holds live (unless forced); its log
 *    handle may append.
 * 2. Archive it through `workspaceRegistry.archiveSession(..., { stopActivity: true })`
 *    so every client drops the row and running work is stopped first.
 * 3. Remove the Session's own directory (the artifact and its historical
 *    generations). The Host SQLite search index reconciles missing sessions on
 *    its next observation, so no index edit is needed here.
 *
 * A Session whose files are already gone is treated as an idempotent cleanup:
 * its leftover archive entry is dropped instead of reporting "unknown".
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, lstat, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'

/** Cordis function-plugin name. */
export const name = 'session-delete'
/**
 * Services the route needs: the carrier and the Session stores. Request
 * authentication is the Web server's own concern: a route defaults to the
 * `required` policy, which admits only a credentialed Peer before the handler
 * runs.
 */
export const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence']

/**
 * Authenticated endpoint the Client menu row posts to. Kept off `/plugins`,
 * which the client-module carrier already owns as a prefix route.
 */
export const ROUTE_PATH = '/dsh-session-delete/delete'

/** Request bodies are one small JSON object; anything larger is hostile. */
const MAX_BODY_BYTES = 8 * 1024

/** Session ids are opaque, path-safe tokens; reject everything else at the wire. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$/

/** One committed generation file inside a Session directory. */
const GENERATION_FILE_PATTERN = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/

/** A project directory key: the `_no-cwd` sentinel or `--<encoded cwd>--`. */
const PROJECT_DIRECTORY_PATTERN = /^(?:_no-cwd|--.*--)$/

const messageOf = error => error instanceof Error ? error.message : String(error)

// A message is evidence of an attachment id, never authority to delete a path.
// Only consider the local DSH object layout and the spill backend's own names.
const digestOf = id => createHash('sha256').update(id).digest('hex')
const spillPattern = /dsh-spill-[a-zA-Z0-9]{6}\/session-[a-f0-9]{12}\/[a-f0-9]{12}-[a-zA-Z0-9._~-]+/g

async function readEvents(store, snapshot, visit) {
  if (snapshot.formatStatus === 'migration-required') throw new Error('unverified legacy session')
  const id = snapshot.header.id
  const handle = await store.open(id, 'read')
  try {
    if (handle.id !== id) throw new Error('session handle identity mismatch')
    const { events } = await handle.read()
    if (snapshot.eventCount !== undefined && events.length < snapshot.eventCount) throw new Error('incomplete history')
    for (const event of events) visit(event)
  } finally {
    await handle.close()
  }
}

async function checkedFile(root, file) {
  const rel = relative(root, file)
  if (!rel || isAbsolute(rel) || rel.split(sep).includes('..')) throw new Error('outside managed storage')
  try {
    const info = await lstat(file, { bigint: true })
    if (!info.isFile() || info.nlink !== 1n || relative(join(await realpath(root), rel), await realpath(file)) !== '') {
      throw new Error('not a private regular file')
    }
    return `${info.dev}:${info.ino}:${info.size}:${info.ctimeNs}`
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

// Prepare a narrow deletion plan while the original log still exists. Check all
// stored sessions, including archived ones and forks, not just sidebar entries.
async function planFiles(ctx, snapshot, home) {
  const store = ctx.sessionPersistence
  const id = snapshot.header.id
  const plan = { files: [], shared: 0, incomplete: false }
  const candidates = new Map()
  const spillDir = `session-${digestOf(id).slice(0, 12)}`
  const temp = tmpdir()
  const add = async (kind, root, file, hash) => {
    try {
      const identity = await checkedFile(root, file)
      if (!identity) return
      if (hash) {
        const digest = createHash('sha256')
        for await (const chunk of createReadStream(file)) digest.update(chunk)
        if (digest.digest('hex') !== hash) throw new Error('attachment content mismatch')
      }
      plan.files.push({ kind, root, file, identity })
    } catch (error) {
      plan.incomplete = true
      await logFailure(`verify-${kind}`, error, id)
    }
  }
  await add('cache', home, join(home, 'storages', 'session_projcache', 'sessions', `${id}.json`))
  try {
    await readEvents(store, snapshot, event => {
      const message = event.type === 'user/message' ? event.data : event.data?.message
      for (const block of message?.content ?? []) {
        if (block.type !== 'image' && block.type !== 'file') continue
        const hash = /^sha256:([a-f0-9]{64})$/.exec(block.attachment?.attachmentId)?.[1]
        if (!hash) { plan.incomplete = true; continue }
        candidates.set(hash, { kind: 'attachment', root: home, hash,
          file: join(home, 'attachments', 'v1', 'objects', hash.slice(0, 2), hash) })
      }
      if (event.type !== 'tool/result') return
      for (const block of message?.content ?? []) {
        if (block.type !== 'text') continue
        const text = block.text.replaceAll('\\', '/')
        for (const [match] of text.matchAll(spillPattern)) {
          const [root, owner, name] = match.split('/')
          const file = join(temp, root, owner, name)
          if (owner !== spillDir || !text.includes(file.replaceAll('\\', '/'))) continue
          candidates.set(name, { kind: 'spill', root: temp, file })
        }
      }
    })
    if (candidates.size === 0) return plan
    const before = await store.list()
    const revisions = new Map()
    for (const other of before) {
      const otherId = other.header.id
      if (!otherId || other.revision === undefined || revisions.has(otherId)) throw new Error('ambiguous session inventory')
      revisions.set(otherId, other.revision)
      if (otherId === id) continue
      await readEvents(store, other, event => {
        // A copied reference in tool metadata or a fork also protects a file.
        const text = JSON.stringify(event)
        for (const key of candidates.keys()) {
          if (text.includes(key)) { candidates.delete(key); plan.shared++ }
        }
      })
      if (!candidates.size) return plan
    }
    if (!revisions.has(id) || revisions.get(id) !== snapshot.revision) throw new Error('target changed')
    for (const { kind, root, file, hash } of candidates.values()) await add(kind, root, file, hash)
    revisions.delete(id)
    plan.revisions = revisions
  } catch (error) {
    plan.files = plan.files.filter(file => file.kind === 'cache')
    plan.incomplete = true
    await logFailure('verify-ownership', error, id)
  }
  return plan
}

async function removePlannedFiles(store, plan, id) {
  const result = { attachment: 0, spill: 0, cache: 0, shared: plan.shared, incomplete: plan.incomplete }
  // Recheck after archive/cancellation, so a new fork or a changed peer
  // protects the planned attachments even if it appeared during deletion.
  if (plan.revisions) {
    try {
      const peers = (await store.list()).filter(row => row.header.id !== id)
      if (peers.length !== plan.revisions.size || peers.some(row => !plan.revisions.has(row.header.id)
        || plan.revisions.get(row.header.id) !== row.revision)) throw new Error('inventory changed')
    } catch (error) {
      result.incomplete = true
      plan.files = plan.files.filter(file => file.kind === 'cache')
      await logFailure('recheck-ownership', error, id)
    }
  }
  for (const { kind, root, file, identity } of plan.files) {
    try {
      const current = await checkedFile(root, file)
      if (!current) continue
      if (identity !== current) throw new Error('candidate changed')
      await unlink(file)
      result[kind]++
      if (kind === 'spill') await rmdir(dirname(file)).catch(() => {})
    } catch (error) {
      result.incomplete = true
      await logFailure(`remove-${kind}`, error, id)
    }
  }
  return result
}

/**
 * Keep one diagnostic line per failed stage. The Harness has no Host log file
 * a Web caller can read, so a stubborn failure must leave evidence behind.
 * @param {string} stage - operation stage that failed.
 * @param {unknown} error - the failure.
 * @param {string} [sessionId] - attempted session, when known.
 */
export async function logFailure(stage, error, sessionId) {
  // Skip under node:test so the suite never writes the user's Home.
  if (process.env.NODE_TEST_CONTEXT !== undefined) return
  try {
    const root = process.env.DSH_HOME ?? tmpdir()
    const line = JSON.stringify({
      at: new Date().toISOString(),
      stage,
      ...(sessionId === undefined ? {} : { sessionId }),
      message: messageOf(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
    await appendFile(join(root, 'session-delete.log'), line + '\n', 'utf8')
  } catch {
    // Diagnostics must never mask the operation's own result.
  }
}

/**
 * Delete one stored Session: refuse unsafe targets, archive it, then remove its
 * durable directory.
 * @param {object} ctx Host context carrying the Session stores.
 * @param {unknown} sessionId Exact stored Session id.
 * @param {{ dryRun?: boolean, force?: boolean }} [options] A dry run resolves
 *   the path without writing; `force` proceeds even when a live agent still
 *   holds the Session, cancelling that agent first.
 * @returns {Promise<object>} The removal result, or a coded refusal.
 */
export async function deleteSession(ctx, sessionId, options = {}) {
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) {
    return { ok: false, code: 'invalid-session-id', message: 'the session id is not a valid stored Session id' }
  }
  let snapshot
  try {
    snapshot = await ctx.sessionPersistence.stat(sessionId)
  } catch (error) {
    return { ok: false, code: 'delete-failed', message: `the session store could not be read: ${messageOf(error)}` }
  }
  const liveAgent = ctx.get('agents')?.get(sessionId)

  // No durable artifact: either the row is a leftover from an earlier delete,
  // or the id is simply unknown. A leftover archived id is cleaned here so a
  // repeated delete reports success instead of "no such session".
  if (snapshot === undefined) {
    if (options.dryRun === true) return { ok: false, code: 'unknown-session', message: 'no stored session has this id' }
    if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
      if (liveAgent !== undefined) {
        return {
          ok: false,
          code: 'gone-live',
          message: 'this session log is already deleted, but the session is still open in a running agent; close it or restart DSH and it disappears',
        }
      }
      try {
        await ctx.workspaceRegistry.unarchiveSession(sessionId)
      } catch (error) {
        return { ok: false, code: 'delete-failed', message: `the leftover archive entry could not be removed: ${messageOf(error)}` }
      }
      return { ok: true, sessionId, path: '', alreadyGone: true }
    }
    return { ok: false, code: 'unknown-session', message: 'no stored session has this id' }
  }

  // A live Session owns an open write handle; deleting its bytes without a
  // forced teardown would leave a running agent appending to a removed path.
  if (liveAgent !== undefined && options.force !== true) {
    return {
      ok: false,
      code: 'session-live',
      message: 'this session is open in a running agent; switch to another session (or restart) and delete it again, or force the delete',
    }
  }

  // A created-but-never-flushed session has no durable artifact; archive is the
  // only operation that can hide it, and an empty session is not worth deleting.
  const artifact = snapshot.location?.path
  if (typeof artifact !== 'string' || artifact.length === 0) {
    return {
      ok: false,
      code: 'unmaterialized-session',
      message: 'this session was never written to disk; archive it instead',
    }
  }

  // The persistence backend locates every artifact as
  // <root>/<project-key>/<encoded-id>/<generation>. Verify that whole shape
  // before removing anything: the artifact must be one committed generation
  // file nested in a Session directory that itself sits directly under a
  // project directory, never in the project or the root that a malformed
  // location could name.
  const artifactPath = resolve(artifact)
  const directory = resolve(dirname(artifactPath))
  const projectDirectory = resolve(dirname(directory))
  if (snapshot.header?.id !== sessionId || basename(directory) !== sessionId
    || !isAbsolute(artifact) || !PROJECT_DIRECTORY_PATTERN.test(basename(projectDirectory))
    || !GENERATION_FILE_PATTERN.test(basename(artifactPath))) {
    return { ok: false, code: 'delete-failed', message: 'the stored artifact path does not name a Session directory' }
  }
  try {
    const info = await lstat(artifactPath)
    if (!info.isFile() || relative(artifactPath, await realpath(artifactPath)) !== '') {
      return { ok: false, code: 'delete-failed', message: 'the stored artifact path does not name a Session directory' }
    }
  } catch (error) {
    return { ok: false, code: 'unknown-session', message: `the stored session artifact is unreadable: ${messageOf(error)}` }
  }
  if (options.dryRun === true) {
    return { ok: true, sessionId, path: directory, dryRun: true }
  }

  const sessionsRoot = dirname(projectDirectory)
  const plan = basename(sessionsRoot) === 'sessions'
    ? await planFiles(ctx, snapshot, dirname(sessionsRoot))
    : { files: [], shared: 0, incomplete: true }

  // Archive first: every client drops the row through the workspace stream, and
  // running work stops before its log disappears. Archiving also closes the
  // `agent/pre-step` gate, so the Session cannot wake again. A failing archive
  // must not block the deletion of an idle Session: the row then leaves the
  // list at the next pull instead of immediately.
  let archived = false
  let archiveWarning
  try {
    await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true })
    archived = true
  } catch (error) {
    await logFailure('archive', error, sessionId)
    if (liveAgent !== undefined) {
      return {
        ok: false,
        code: 'delete-failed',
        message: `the running session could not be archived: ${messageOf(error)}`,
      }
    }
    archiveWarning = messageOf(error)
  }
  if (liveAgent !== undefined) {
    // A forced delete tears the agent's open activity down before its bytes go;
    // the Session itself stays registered until this process ends.
    try {
      liveAgent.cancel({ kind: 'disposed' })
    } catch {
      // The cancel is best-effort: the archived gate already blocks new work.
    }
  }
  try {
    await rm(directory, { recursive: true, force: false })
  } catch (firstError) {
    // Windows may hold a transient handle; one short retry settles most cases.
    try {
      await new Promise(done => setTimeout(done, 200))
      await rm(directory, { recursive: true, force: false })
    } catch (error) {
      await logFailure('remove', error, sessionId)
      return {
        ok: false,
        code: 'remove-failed',
        message: `the session was archived but its files could not be removed: ${messageOf(error)}`,
        archived,
      }
    }
  }
  // The workspace accounting is left for the activation sweep: detaching it
  // while the stale client still lists the row would move that row to
  // "Ungrouped" instead of leaving it where it was until the next start.
  return {
    ok: true,
    sessionId,
    path: directory,
    archived,
    removed: true,
    cleanup: await removePlannedFiles(ctx.sessionPersistence, plan, sessionId),
    ...(archiveWarning === undefined ? {} : { warning: `archive failed: ${archiveWarning}` }),
  }
}

/** Map one operation failure to the route's HTTP status. */
function statusFor(code) {
  switch (code) {
    case 'invalid-session-id': return 400
    case 'unknown-session': return 404
    case 'session-live': return 409
    case 'gone-live': return 409
    case 'unmaterialized-session': return 409
    default: return 500
  }
}

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Collect a bounded request body; null past the ceiling (the remainder is drained). */
async function readBoundedBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/**
 * Drop archived ids whose stored Session is gone: leftovers of earlier deletes
 * whose files were removed after the archive write. Runs at activation, before
 * any client can render a ghost row, and never touches a Session that still
 * exists or is live.
 * @param {object} ctx Host context carrying the Session stores.
 * @returns {Promise<number>} how many archive entries were dropped.
 */
export async function sweepOrphanedArchives(ctx) {
  let stored
  try {
    stored = new Set((await ctx.sessionPersistence.list()).map(snapshot => snapshot.header.id))
  } catch {
    // A storage fault is not a reason to rewrite archive state.
    return 0
  }
  let dropped = 0
  for (const sessionId of [...ctx.workspaceRegistry.archivedSessionIds]) {
    if (stored.has(sessionId)) continue
    if (ctx.get('agents')?.get(sessionId) !== undefined) continue
    try {
      await ctx.workspaceRegistry.unarchiveSession(sessionId)
      dropped += 1
    } catch {
      // Keep the id; the next start retries this cleanup.
    }
  }

  // The matching accounting slots are inert but keep the registry warning
  // about missing sessions at every start; detach them while it is safe.
  let workspaces = []
  try {
    workspaces = ctx.workspaceRegistry.list()
  } catch {
    workspaces = []
  }
  for (const workspace of workspaces) {
    for (const sessionId of [...workspace.sessionIds]) {
      if (stored.has(sessionId)) continue
      if (ctx.get('agents')?.get(sessionId) !== undefined) continue
      try {
        await workspace.detachSession(sessionId)
      } catch {
        // Accounting cleanup is best effort.
      }
    }
  }
  return dropped
}

/**
 * Validate one delete request and answer it. The Web server has already
 * enforced the route's `required` authentication policy by the time this runs.
 * @param {object} ctx Host context carrying the Session stores.
 * @param {import('node:http').IncomingMessage} req carrier request.
 * @param {import('node:http').ServerResponse} res carrier response.
 */
async function handleDeleteRequest(ctx, req, res) {
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.setHeader('allow', 'POST')
    res.end()
    return
  }
  const body = await readBoundedBody(req)
  if (body === null) {
    sendJson(res, 413, { ok: false, code: 'invalid-session-id', message: 'request body is too large' })
    return
  }
  let payload
  try {
    payload = JSON.parse(body)
  } catch {
    sendJson(res, 400, { ok: false, code: 'invalid-session-id', message: 'request body is not JSON' })
    return
  }
  const sessionId = typeof payload === 'object' && payload !== null
    ? Reflect.get(payload, 'sessionId')
    : undefined
  const force = typeof payload === 'object' && payload !== null
    ? Reflect.get(payload, 'force') === true
    : false
  const result = await deleteSession(ctx, sessionId, { force })
  if (result.ok) {
    sendJson(res, 200, result)
    return
  }
  sendJson(res, statusFor(result.code), result)
}

/**
 * Register the delete route behind the connection trust fence.
 * @param {object} ctx Host context carrying the Web server and Session stores.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    // Explicit even though it is the Web server's default: this endpoint
    // mutates durable state and must never be reachable anonymously.
    auth: 'required',
    handler: async (req, res) => {
      try {
        await handleDeleteRequest(ctx, req, res)
      } catch (error) {
        await logFailure('route', error)
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, code: 'server-error', message: messageOf(error) })
        } else {
          res.end()
        }
      }
    },
  }), `session-delete: POST ${ROUTE_PATH}`)

  // A delete archives before it removes files, so a failed removal (or a crash
  // between the two) can leave an id archived with no Session behind it. Drop
  // those now: no client is rendering yet during activation.
  ctx.effect(() => {
    void sweepOrphanedArchives(ctx).catch(() => {})
  }, 'session-delete: orphaned archive sweep')
}
