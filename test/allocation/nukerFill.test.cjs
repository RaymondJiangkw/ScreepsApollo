const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C } = require('./world.cjs')

const { RESOURCE_ENERGY: ENERGY, RESOURCE_GHODIUM: GHODIUM, NUKER_ENERGY_CAPACITY, NUKER_GHODIUM_CAPACITY } = C

function setup({ energyGap = 0, ghodiumGap = 0, built = true, storage, terminal } = {}) {
    const world = createWorld()
    const room = world.addRoom('W1N1', { storage, terminal })
    room.controller.level = 8
    const nuker = world.addNuker(room, {
        built,
        contents: { [ENERGY]: NUKER_ENERGY_CAPACITY - energyGap, [GHODIUM]: NUKER_GHODIUM_CAPACITY - ghodiumGap }
    })
    world.issueNukerFill(room.name)
    return { ...world, room, nuker, queue: world.queues.get(room.name) }
}

function addStock(world, source, resourceType, amount) {
    source.store.change(resourceType, amount)
    world.Apollo.res.signal(source.id, resourceType, amount)
}

test('waits for the planned nuker and starts as soon as construction completes', () => {
    const world = setup({ energyGap: 2_000, built: false, storage: { [ENERGY]: 2_000 } })

    world.tick()
    assert.equal(world.queue.length, 0)
    const processes = world.Apollo.proc.inspectRooms().filter(proc => proc.roomName === world.room.name)
    assert.deepEqual(Array.from(processes, proc => proc.state), ['Stuck', 'Stuck'])
    assert.deepEqual(world.logs, [])

    world.nuker.finishConstruction()
    world.tick()
    assert.equal(world.queue.length, 1)
    assert.equal(world.queue[0].content[0].amount, 2_000)
})

test('waits on Storage for a transfer unit, then uses the smaller final gap', () => {
    const world = setup({ energyGap: 1_200, terminal: { [ENERGY]: 5_000 } })
    const energyProc = () => world.Apollo.proc.inspectRooms().find(proc => proc.description.endsWith(`(${ENERGY})`))

    world.tick()
    const waitingSince = energyProc().lastRun
    addStock(world, world.room.terminal, ENERGY, 1_000)
    addStock(world, world.room.storage, ENERGY, 999)
    world.tick()
    assert.equal(energyProc().lastRun, waitingSince)
    assert.equal(world.queue.length, 0)

    addStock(world, world.room.storage, ENERGY, 1)
    world.tick()
    assert.equal(world.queue.length, 1)
    assert.equal(world.queue[0].fromId, world.room.storage.id)
    assert.equal(world.queue[0].content[0].amount, 1_000)
    world.completeLocalMove(world.queue[0])
    world.tick()

    addStock(world, world.room.storage, ENERGY, 199)
    world.tick()
    assert.equal(world.queue.length, 0)
    addStock(world, world.room.storage, ENERGY, 1)
    world.tick()
    assert.equal(world.queue.length, 1)
    assert.equal(world.queue[0].content[0].amount, 200)
    world.completeLocalMove(world.queue[0])
    assert.equal(world.nuker.store.getFreeCapacity(ENERGY), 0)
})

test('returns to waiting on capacity if it is reserved while Storage is empty', () => {
    const world = setup({ energyGap: 800 })
    const { res } = world.Apollo

    world.tick()
    assert.equal(res.request({ id: world.nuker.id, resourceType: res.CAPACITY_ENERGY, amount: 800 }), C.OK)
    addStock(world, world.room.storage, ENERGY, 800)
    world.tick()
    world.tick()
    assert.equal(world.queue.length, 0)
    assert.equal(world.available(world.room.storage, ENERGY), 800)

    res.signal(world.nuker.id, res.CAPACITY_ENERGY, 800)
    world.tick()
    assert.equal(world.queue.length, 1)
    assert.equal(world.queue[0].content[0].amount, 800)
})

test('deducts launch fuel once in the current tick and signals capacity in the next tick', () => {
    const world = setup({ storage: { [ENERGY]: 2_000, [GHODIUM]: 1_000 } })
    const { nuker, Apollo: { res } } = world

    world.tick()
    assert.equal(world.queue.length, 0)
    assert.equal(nuker.launchNuke(), C.OK)
    assert.equal(nuker.launchNuke(), C.OK)
    assert.equal(world.available(nuker, ENERGY), 0)
    assert.equal(world.available(nuker, GHODIUM), 0)
    assert.equal(nuker.store.getUsedCapacity(ENERGY), NUKER_ENERGY_CAPACITY)
    assert.equal(nuker.store.getUsedCapacity(GHODIUM), NUKER_GHODIUM_CAPACITY)
    assert.equal(world.available(nuker, res.CAPACITY_ENERGY), 0)
    assert.equal(world.available(nuker, res.CAPACITY_MINERAL), 0)

    world.tick()
    const queued = Object.fromEntries(Array.from(world.queue).flatMap(task => task.content)
        .map(({ resourceType, amount }) => [resourceType, amount]))
    assert.deepEqual(queued, { [ENERGY]: 2_000, [GHODIUM]: 1_000 })
    assert.equal(world.available(nuker, res.CAPACITY_ENERGY), NUKER_ENERGY_CAPACITY - 2_000)
    assert.equal(world.available(nuker, res.CAPACITY_MINERAL), NUKER_GHODIUM_CAPACITY - 1_000)
    assert.equal(world.logs.some(message => message.includes('发射后扣除燃料失败')), false)
})

test('leaves the ledger alone when the launch is rejected', () => {
    const world = setup({ ghodiumGap: 1 })
    const { nuker, Apollo: { res } } = world

    world.tick()
    assert.equal(nuker.launchNuke(), C.ERR_NOT_ENOUGH_RESOURCES)
    world.tick()
    assert.equal(world.available(nuker, ENERGY), NUKER_ENERGY_CAPACITY)
    assert.equal(world.available(nuker, GHODIUM), NUKER_GHODIUM_CAPACITY - 1)
    assert.equal(world.available(nuker, res.CAPACITY_ENERGY), 0)
    assert.equal(world.available(nuker, res.CAPACITY_MINERAL), 1)
    assert.deepEqual(world.logs, [])
})

test('reports a missing owned controller or nuker in Chinese', () => {
    for (const [invalidate, message] of [
        [world => { delete world.room.controller }, '找不到己方控制器'],
        [world => { world.nuker.my = false }, '找不到己方核弹井']
    ]) {
        const world = setup()
        invalidate(world)
        world.tick()
        assert(world.logs.some(log => log.includes(message)), message)
        assert.equal(world.queue.length, 0)
    }
})
