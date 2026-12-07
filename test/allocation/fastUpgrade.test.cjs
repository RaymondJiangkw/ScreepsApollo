const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C, Store } = require('./world.cjs')

const { RESOURCE_ENERGY: ENERGY, WORK, CARRY, MOVE } = C
const FULL = C.CONTROLLER_DOWNGRADE[8]
const THRESHOLD = FULL / 10

function setup({ level = 8, ticksToDowngrade = FULL } = {}) {
    const designs = new Map()
    const acquired = []
    const released = []
    const upgrades = []
    const boosts = []
    let downgradeReads = 0
    const world = createWorld({
        creepModule: {
            design(type, design) { designs.set(type, design) },
            acquire(type, roomName, assign) {
                const body = Array.from(designs.get(type).body[room.controller.level])
                const capacity = body.filter(part => part === CARRY).length * C.CARRY_CAPACITY
                const name = `upgrader-${acquired.length}`
                world.Game.creeps[name] = {
                    body: body.map(type => ({ type, hits: 100 })),
                    hits: 100, hitsMax: 100, ticksToLive: C.CREEP_LIFE_TIME,
                    pos: { roomName, getRangeTo: () => 1 },
                    store: new Store({ [ENERGY]: capacity }, capacity),
                    upgradeController(controller) {
                        assert.equal(controller, room.controller)
                        upgrades.push(name)
                        return C.OK
                    }
                }
                acquired.push({ name, body })
                assign(name)
                return C.OK
            },
            release(name) { released.push(name) },
            cancel(name) { delete world.Game.creeps[name] }
        }
    })
    const room = world.addRoom('W1N1')
    room.find = type => {
        assert.equal(type, C.FIND_SOURCES)
        return []
    }
    room.controller.level = level
    Object.defineProperty(room.controller, 'ticksToDowngrade', {
        get() {
            downgradeReads++
            return ticksToDowngrade
        },
        set(ticks) { ticksToDowngrade = ticks }
    })
    world.startFastUpgrade(room, {
        reserve: () => [() => undefined, []],
        boost(handler, workerName) {
            boosts.push(workerName())
            return C.OK
        }
    })
    return { ...world, room, acquired, released, upgrades, boosts, downgradeReads: () => downgradeReads }
}

test('sleeps until the calculated wake tick and does not poll during active upgrades', () => {
    const world = setup({ ticksToDowngrade: THRESHOLD + 40 })
    const { controller } = world.room

    world.tick()
    const wakeAt = world.Game.time + 40
    const readsBeforeSleep = world.downgradeReads()
    controller.ticksToDowngrade = THRESHOLD + 1
    world.tick(wakeAt - 1)
    assert.equal(world.acquired.length, 0)
    assert.equal(world.downgradeReads(), readsBeforeSleep)

    controller.ticksToDowngrade = THRESHOLD
    world.tick(wakeAt)
    const [upgrader] = world.acquired
    assert.deepEqual(upgrader.body, [CARRY, WORK, MOVE, MOVE])
    assert.deepEqual(world.upgrades, [upgrader.name])
    assert.deepEqual(world.boosts, [])

    const readsAfterWake = world.downgradeReads()
    controller.ticksToDowngrade = THRESHOLD + 100
    world.tick()
    assert.deepEqual(world.upgrades, [upgrader.name, upgrader.name])
    assert.equal(world.downgradeReads(), readsAfterWake)
})

test('limits the last load to the upgrades needed to fill the controller and sleeps again', () => {
    const world = setup({ ticksToDowngrade: THRESHOLD })
    const { controller } = world.room
    world.tick()
    delete world.Game.creeps[world.acquired[0].name]
    controller.ticksToDowngrade = FULL - C.CONTROLLER_DOWNGRADE_RESTORE
    world.tick()
    world.tick()
    const last = world.acquired[1]
    assert.equal(world.upgrades.length, 2)
    controller.ticksToDowngrade = FULL
    world.tick()
    assert.deepEqual(world.released, [last.name])
    assert.equal(world.upgrades.length, 2)

    const wakeAt = world.Game.time + FULL - THRESHOLD
    controller.ticksToDowngrade = THRESHOLD + 1
    world.tick(wakeAt - 1)
    assert.equal(world.acquired.length, 2)
    controller.ticksToDowngrade = THRESHOLD
    world.tick(wakeAt)
    assert.equal(world.acquired.length, 3)
})

test('replaces an expired creep while restoring a controller above 10%', () => {
    const world = setup({ ticksToDowngrade: THRESHOLD })
    world.tick()
    const [first] = world.acquired
    assert.deepEqual(world.upgrades, [first.name])

    world.room.controller.ticksToDowngrade = FULL / 2
    delete world.Game.creeps[first.name]
    world.tick()
    world.tick()
    assert.equal(world.acquired.length, 2)
    assert.deepEqual(world.upgrades, [first.name, world.acquired[1].name])
})

test('waits for 10% again after restarting during an unfinished restore', () => {
    const beforeReset = setup({ ticksToDowngrade: THRESHOLD })
    beforeReset.tick()
    beforeReset.room.controller.ticksToDowngrade = FULL / 2
    beforeReset.tick()
    assert.equal(beforeReset.upgrades.length, 2)

    const afterReset = setup({ ticksToDowngrade: beforeReset.room.controller.ticksToDowngrade })
    afterReset.tick()
    assert.equal(afterReset.acquired.length, 0)
    const wakeAt = afterReset.Game.time + beforeReset.room.controller.ticksToDowngrade - THRESHOLD
    afterReset.room.controller.ticksToDowngrade = THRESHOLD
    afterReset.tick(wakeAt)
    assert.equal(afterReset.upgrades.length, 1)
})

test('continues ordinary upgrading below RCL 8 and pauses after reaching RCL 8', () => {
    const world = setup({ level: 7, ticksToDowngrade: C.CONTROLLER_DOWNGRADE[7] })
    world.tick()
    const [upgrader] = world.acquired
    assert.deepEqual(world.boosts, [upgrader.name])
    assert.deepEqual(world.upgrades, [upgrader.name])

    Object.assign(world.room.controller, { level: 8, ticksToDowngrade: FULL / 2 })
    world.tick()
    assert.deepEqual(world.released, [upgrader.name])
    assert.deepEqual(world.upgrades, [upgrader.name])
})
