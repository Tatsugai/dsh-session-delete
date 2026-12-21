import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deleteSession, sweepOrphanedArchives } from '../index.js'

/** One on-disk session directory shaped like the JSONL backend's layout. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'session-delete-'))
  const dir = join(root, '--tmp-project-a--', 'abc-123')
  await mkdir(dir, { recursive: true })
  const artifact = join(dir, 'session.v4.jsonl.zstd')
  await writeFile(artifact, 'x')
  return { root, dir, artifact }
}

function hostFor({ artifact, live = false, archive, cancelled = [], archived = [], unarchived = [] } = {}) {
  return {
    get: service => (service === 'agents'
      ? { get: () => (live ? { cancel: cause => cancelled.push(cause) } : undefined) }
      : undefined),
    sessionPersistence: {
      stat: async () => (artifact === undefined ? undefined : {
        header: { id: 'abc-123', cwd: 'example-project' },
        location: { kind: 'jsonl', path: artifact },
      }),
      list: async () => [],
    },
    workspaceRegistry: {
      archivedSessionIds: archived,
      archiveSession: async (id, options) => { archive?.push({ id, options }) },
      unarchiveSession: async (id) => { unarchived.push(id) },
    },
  }
}

test('archives then removes the session directory', async () => {
  const { dir, artifact } = await fixture()
  const archive = []
  const result = await deleteSession(hostFor({ artifact, archive }), 'abc-123')
  assert.equal(result.ok, true)
  assert.equal(result.removed, true)
  assert.deepEqual(archive, [{ id: 'abc-123', options: { stopActivity: true } }])
  await assert.rejects(stat(dir), { code: 'ENOENT' })
})

test('dry run resolves without archiving or deleting', async () => {
  const { dir, artifact } = await fixture()
  const archive = []
  const result = await deleteSession(hostFor({ artifact, archive }), 'abc-123', { dryRun: true })
  assert.equal(result.ok, true)
  assert.equal(result.dryRun, true)
  assert.equal(result.path, dir)
  assert.equal(archive.length, 0)
  assert.equal((await stat(dir)).isDirectory(), true)
})

test('refuses a live session without archiving', async () => {
  const { dir, artifact } = await fixture()
  const archive = []
  const result = await deleteSession(hostFor({ artifact, live: true, archive }), 'abc-123')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'session-live')
  assert.equal(archive.length, 0)
  assert.equal((await stat(dir)).isDirectory(), true)
})

test('forces a live session: cancels the agent, archives, then removes', async () => {
  const { dir, artifact } = await fixture()
  const archive = []
  const cancelled = []
  const result = await deleteSession(
    hostFor({ artifact, live: true, archive, cancelled }),
    'abc-123',
    { force: true },
  )
  assert.equal(result.ok, true)
  assert.equal(result.removed, true)
  assert.deepEqual(archive, [{ id: 'abc-123', options: { stopActivity: true } }])
  assert.deepEqual(cancelled, [{ kind: 'disposed' }])
  await assert.rejects(stat(dir), { code: 'ENOENT' })
})

test('reports an unknown session', async () => {
  const result = await deleteSession(hostFor({ artifact: undefined }), 'abc-123')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unknown-session')
})

test('cleans the archive entry of a session whose files are already gone', async () => {
  const unarchived = []
  const result = await deleteSession(
    hostFor({ artifact: undefined, archived: ['abc-123'], unarchived }),
    'abc-123',
  )
  assert.equal(result.ok, true)
  assert.equal(result.alreadyGone, true)
  assert.deepEqual(unarchived, ['abc-123'])
})

test('keeps the archive entry when the deleted session is still live', async () => {
  const unarchived = []
  const result = await deleteSession(
    hostFor({ artifact: undefined, live: true, archived: ['abc-123'], unarchived }),
    'abc-123',
  )
  assert.equal(result.ok, false)
  assert.equal(result.code, 'gone-live')
  assert.deepEqual(unarchived, [])
})

test('refuses an unmaterialized session', async () => {
  const ctx = {
    get: () => undefined,
    sessionPersistence: { stat: async () => ({ header: { cwd: '/tmp/project-a' } }) },
    workspaceRegistry: { archivedSessionIds: [], archiveSession: async () => {} },
  }
  const result = await deleteSession(ctx, 'abc-123')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unmaterialized-session')
})

test('rejects malformed ids before touching storage', async () => {
  for (const id of ['', '../x', 'a/b', 'x'.repeat(200), undefined]) {
    const result = await deleteSession({ get: () => undefined }, id)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-session-id')
  }
})

test('refuses a non-directory artifact directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-delete-'))
  const file = join(root, 'not-a-directory')
  await writeFile(file, 'x')
  const ctx = {
    get: () => undefined,
    sessionPersistence: { stat: async () => ({ location: { kind: 'jsonl', path: join(file, 'session.v4.jsonl.zstd') } }) },
    workspaceRegistry: { archivedSessionIds: [], archiveSession: async () => { throw new Error('must not archive') } },
  }
  const result = await deleteSession(ctx, 'abc-123')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'delete-failed')
  await rm(root, { recursive: true, force: true })
})

test('still removes an idle session when archiving fails', async () => {
  const { dir, artifact } = await fixture()
  const ctx = hostFor({ artifact })
  ctx.workspaceRegistry.archiveSession = async () => { throw new Error('archive broke') }
  const result = await deleteSession(ctx, 'abc-123')
  assert.equal(result.ok, true)
  assert.equal(result.removed, true)
  assert.equal(result.archived, false)
  assert.match(result.warning, /archive failed: archive broke/)
  await assert.rejects(stat(dir), { code: 'ENOENT' })
})

test('refuses a live session whose archive fails', async () => {
  const { dir, artifact } = await fixture()
  const ctx = hostFor({ artifact, live: true })
  ctx.workspaceRegistry.archiveSession = async () => { throw new Error('archive broke') }
  const result = await deleteSession(ctx, 'abc-123', { force: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'delete-failed')
  assert.equal((await stat(dir)).isDirectory(), true)
})

test('leaves workspace accounting to the startup sweep', async () => {
  const { artifact } = await fixture()
  const detached = []
  const ctx = hostFor({ artifact })
  ctx.workspaceRegistry.list = () => [{
    sessionIds: ['abc-123'],
    detachSession: async (id) => { detached.push(id) },
  }]
  const result = await deleteSession(ctx, 'abc-123')
  assert.equal(result.ok, true)
  assert.deepEqual(detached, [])
})

test('drops archived ids whose stored session is gone', async () => {
  const unarchived = []
  const ctx = {
    get: () => undefined,
    sessionPersistence: { list: async () => [{ header: { id: 'alive' } }] },
    workspaceRegistry: {
      archivedSessionIds: ['alive', 'dead'],
      unarchiveSession: async (id) => { unarchived.push(id) },
    },
  }
  assert.equal(await sweepOrphanedArchives(ctx), 1)
  assert.deepEqual(unarchived, ['dead'])
})

test('keeps an archived id while its agent is live', async () => {
  const unarchived = []
  const ctx = {
    get: () => ({ get: () => ({}) }),
    sessionPersistence: { list: async () => [] },
    workspaceRegistry: {
      archivedSessionIds: ['dead'],
      unarchiveSession: async (id) => { unarchived.push(id) },
    },
  }
  assert.equal(await sweepOrphanedArchives(ctx), 0)
  assert.deepEqual(unarchived, [])
})

test('detaches accounted ids whose stored session is gone', async () => {
  const detached = []
  const ctx = {
    get: () => undefined,
    sessionPersistence: { list: async () => [{ header: { id: 'alive' } }] },
    workspaceRegistry: {
      archivedSessionIds: [],
      list: () => [{ sessionIds: ['alive', 'dead'], detachSession: async (id) => { detached.push(id) } }],
      unarchiveSession: async () => {},
    },
  }
  assert.equal(await sweepOrphanedArchives(ctx), 0)
  assert.deepEqual(detached, ['dead'])
})

test('leaves archive state alone when storage cannot be listed', async () => {
  const unarchived = []
  const ctx = {
    get: () => undefined,
    sessionPersistence: { list: async () => { throw new Error('unreadable') } },
    workspaceRegistry: {
      archivedSessionIds: ['dead'],
      unarchiveSession: async (id) => { unarchived.push(id) },
    },
  }
  assert.equal(await sweepOrphanedArchives(ctx), 0)
  assert.deepEqual(unarchived, [])
})
