import { describe, expect, it } from 'vitest'

import { createDb, defaultConfig } from './db'
import { startJob, tick, totalMs, viewJob } from './sim'
import { applyTweaks } from './tweaks'

/** The mock's jobs follow the clock: what a poll sees at a moment, and what a finished job leaves behind. */
describe('mock jobs', () => {
  it('runs an upgrade through its steps and installs the new version', () => {
    const db = createDb('running')
    applyTweaks(db, ['service-update'])
    const job = startJob(db, { kind: 'upgrade', from: '1.3.2', to: '1.4.0', startedAt: 0 })
    const at = (ms: number) => viewJob(db, job, ms / db.speed)
    expect(at(1000).steps.map((step) => step.status)).toEqual([
      'running',
      'pending',
      'pending',
      'pending',
    ])
    expect(at(1000).steps[0]?.progress?.detail?.key).toBe('{doneBytes} of {totalBytes}')
    const verify = at(38_000 + 2_000 + 18_000)
    expect(verify.steps[2]?.progress?.detail?.args).toEqual({ seconds: 18, limit: 120 })
    const end = totalMs(job)
    expect(at(end).status).toBe('succeeded')
    tick(db, end / db.speed)
    expect(db.container?.version).toBe('1.4.0')
    expect(db.updates.service.available).toBeNull()
    expect(viewJob(db, job, end / db.speed).result?.version).toBe('1.4.0')
  })

  it('rolls back with the reason when the new version does not start', () => {
    const db = createDb('running')
    applyTweaks(db, ['fail-memory'])
    const job = startJob(db, { kind: 'upgrade', from: '1.3.2', to: '1.4.0', startedAt: 0 })
    const before = viewJob(db, job, 1)
    expect(before.steps.map((step) => step.key)).toEqual([
      'download',
      'create',
      'verify',
      'cleanup',
    ])
    const view = viewJob(db, job, totalMs(job) / db.speed)
    expect(view.status).toBe('rolled_back')
    expect(view.steps.map((step) => `${step.key}:${step.status}`)).toEqual([
      'download:done',
      'create:done',
      'verify:failed',
      'rollback:done',
    ])
    expect(view.failure).toMatchObject({ reason: 'out_of_memory', previous: '1.3.2' })
    expect(view.log?.some((entry) => 'raw' in entry)).toBe(true)
    tick(db, totalMs(job) / db.speed)
    expect(db.container?.version).toBe('1.3.2')
  })

  it('serves the log from an offset', () => {
    const db = createDb('running')
    const job = startJob(db, { kind: 'upgrade', from: '1.3.2', to: '1.4.0', startedAt: 0 })
    const all = viewJob(db, job, totalMs(job) / db.speed)
    const rest = viewJob(db, job, totalMs(job) / db.speed, 3)
    expect(rest.log).toEqual(all.log?.slice(3))
    expect(rest.nextOffset).toBe(all.nextOffset)
  })

  it('switches the package and starts the plan’s service step after the install', () => {
    const db = createDb('running')
    db.plan = { id: 'p1', service: '1.4.0' }
    const job = startJob(db, {
      kind: 'package_upgrade',
      from: '1.1.0',
      to: '1.2.0',
      plan: { id: 'p1', step: 1, of: 2, next: { kind: 'upgrade', to: '1.4.0' } },
      startedAt: 0,
    })
    tick(db, 3_000 / db.speed)
    expect(db.manager.version).toBe('1.1.0')
    tick(db, (3_000 + 1_000 + 20_000) / db.speed)
    expect(db.manager.version).toBe('1.2.0')
    const next = db.jobs.find((candidate) => candidate.kind === 'upgrade')
    expect(next?.plan).toEqual({ id: 'p1', step: 2, of: 2, next: null })
    expect(viewJob(db, job, totalMs(job) / db.speed).status).toBe('succeeded')
  })

  it('installs a container with the setup code, or fails without one', () => {
    const db = createDb('fresh')
    const config = structuredClone(defaultConfig)
    const job = startJob(db, { kind: 'install', config, startedAt: 0 })
    tick(db, totalMs(job) / db.speed)
    expect(db.installed).toBe(true)
    expect(db.setupCode).not.toBeNull()

    const failing = createDb('fresh')
    applyTweaks(failing, ['fail-install-port'])
    const failed = startJob(failing, { kind: 'install', config, startedAt: 0 })
    tick(failing, totalMs(failed) / failing.speed)
    expect(failing.installed).toBe(false)
    expect(failing.previous).toEqual(config)
    expect(viewJob(failing, failed, totalMs(failed)).failure?.reason).toBe('port_in_use')
  })
})
