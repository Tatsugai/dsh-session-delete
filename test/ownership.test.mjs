import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { deleteSession } from '../index.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const absent = file => assert.rejects(stat(file), { code: 'ENOENT' })
const exists = async file => assert.equal((await stat(file)).isFile(), true)

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-delete-test-'))
  const spills = await mkdtemp(join(tmpdir(), 'dsh-spill-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(spills, { recursive: true, force: true })
  })
  const id = 'session-example'
  const artifact = join(root, 'sessions', '_no-cwd', id, 'session.v4.jsonl.zstd')
  const cache = join(root, 'storages', 'session_projcache', 'sessions', `${id}.json`)
  const spill = join(spills, `session-${hash(id).slice(0, 12)}`, 'abc321def432-example.txt')
  const original = join(root, 'workspace', 'user.txt')
  const objectPath = key => join(root, 'attachments', 'v1', 'objects', key.slice(0, 2), key)
  const attachment = objectPath(hash('example'))
  const shared = objectPath(hash('shared'))
  for (const file of [artifact, cache, spill, original, attachment, shared]) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, file === shared ? 'shared' : 'example')
  }
  const image = { type: 'image', attachment: { attachmentId: `sha256:${hash('shared')}` } }
  const file = { type: 'file', attachment: { name: original, attachmentId: `sha256:${hash('example')}` } }
  const events = [
    { type: 'user/message', data: { content: [image, file, file] } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: `Full output: ${spill}\n${original}` }] } } },
  ]
  const peer = [{ type: 'user/message', data: { content: [image] } }]
  const target = { header: { id }, location: { path: artifact }, revision: 'v1' }
  const fork = { header: { id: 'session-fork', parentSession: id }, revision: 'v1' }
  const closed = []
  const ctx = {
    get: () => undefined,
    workspaceRegistry: { archivedSessionIds: [fork.header.id], archiveSession: async () => {} },
    sessionPersistence: {
      stat: async () => target,
      list: async () => [target, fork],
      open: async (key, mode) => {
        assert.equal(mode, 'read')
        return { id: key, read: async () => ({ events: key === id ? events : peer }), close: async () => closed.push(key) }
      },
    },
  }
  return { id, ctx, target, fork, events, peer, closed, cache, artifact, attachment, shared, spill, original }
}

test('removes exclusive files and cache, preserving archived fork references and originals', async t => {
  const f = await fixture(t)
  const result = await deleteSession(f.ctx, f.id)
  assert.deepEqual(result.cleanup, { attachment: 1, spill: 1, cache: 1, shared: 1, incomplete: false })
  assert.deepEqual(f.closed, [f.id, f.fork.header.id])
  for (const path of [f.artifact, f.attachment, f.spill, f.cache]) await absent(path)
  for (const path of [f.shared, f.original]) await exists(path)
})

test('keeps shared spills and attachments', async t => {
  const f = await fixture(t)
  f.peer.push(...f.events)
  const result = await deleteSession(f.ctx, f.id, { force: true })
  assert.equal(result.cleanup.shared, 3)
  for (const path of [f.attachment, f.shared, f.spill]) await exists(path)
})

test('retains candidates when a peer cannot be read or changes during archive', async t => {
  for (const reason of ['read', 'revision']) {
    const f = await fixture(t)
    if (reason === 'read') f.fork.formatStatus = 'migration-required'
    else f.ctx.workspaceRegistry.archiveSession = async () => { f.fork.revision = 'changed' }
    const result = await deleteSession(f.ctx, f.id)
    assert.equal(result.cleanup.incomplete, true)
    for (const path of [f.attachment, f.shared, f.spill, f.original]) await exists(path)
  }
})

test('never follows redirected storage or removes mismatched bytes', async t => {
  const f = await fixture(t)
  await writeFile(f.attachment, 'not the original object')
  await rm(dirname(f.spill), { recursive: true })
  await symlink(dirname(f.original), dirname(f.spill), 'junction')
  const redirected = join(dirname(f.original), 'abc321def432-example.txt')
  await writeFile(redirected, 'not a spill')
  const result = await deleteSession(f.ctx, f.id)
  assert.equal(result.cleanup.incomplete, true)
  await exists(f.attachment)
  await exists(redirected)
})

test('no cleanup on preview or identity mismatch', async t => {
  const f = await fixture(t)
  assert.equal((await deleteSession(f.ctx, f.id, { dryRun: true })).dryRun, true)
  f.target.header.id = 'session-other'
  assert.equal((await deleteSession(f.ctx, f.id)).ok, false)
  for (const path of [f.artifact, f.attachment, f.shared, f.spill, f.cache]) await exists(path)
})
