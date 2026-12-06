const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C } = require('./world.cjs')

const { RESOURCE_ENERGY: ENERGY, RESOURCE_HYDROGEN: H, RESOURCE_OXYGEN: O } = C

function producer(world, name, { energy = 20_000, hydrogen = 8_000 } = {}) {
    const room = world.addRoom(name, { mineral: H, terminal: { [ENERGY]: energy, [H]: hydrogen, [O]: 6_000 } })
    world.register(room)
    return room
}

function receiver(world, name, { energy = 9_000, hydrogen = 0, storage = {}, capacity, unload } = {}) {
    const room = world.addRoom(name, {
        mineral: O, terminal: { [ENERGY]: energy, [H]: hydrogen, [O]: 6_000 }, storage, capacity
    })
    world.register(room, { unload })
    return room
}

test('uses one nearest producer and ignores registration order', () => {
    const world = createWorld()
    producer(world, 'W8N1')
    producer(world, 'W1N1')
    receiver(world, 'W2N1')

    world.tick()
    assert.deepEqual(world.shipments.map(({ from, to, resource, amount }) => [from, to, resource, amount]), [
        ['W1N1', 'W2N1', H, world.allocation.mineral.receiveTarget]
    ])
})

for (const unavailable of ['empty', 'cooling', 'inactive', 'disconnected']) {
    test(`tries the next producer when the nearest is ${unavailable}`, () => {
        const world = createWorld()
        const near = producer(world, 'W1N1', { hydrogen: unavailable === 'empty' ? 0 : 8_000 })
        producer(world, 'W8N1')
        receiver(world, 'W2N1')
        if (unavailable === 'cooling') near.terminal.cooldownUntil = world.Game.time + 5
        if (unavailable === 'inactive') near.terminal.active = false
        if (unavailable === 'disconnected') near.terminal.result = C.ERR_NO_PATH

        world.tick()
        assert.deepEqual(world.shipments.map(({ from }) => from), ['W8N1'])
        if (unavailable === 'disconnected') {
            assert.deepEqual(world.attempts.map(({ from }) => from), ['W1N1', 'W8N1'])
            assert.equal(world.available(near.terminal, H), 8_000)
        }
    })
}

test('calculates demand from unreserved stock and keeps receiver capacity in reserve', () => {
    const world = createWorld()
    producer(world, 'W1N1')
    const target = receiver(world, 'W2N1', { hydrogen: 5_000, capacity: 31_500 })
    assert.equal(world.Apollo.res.request({ id: target.terminal.id, resourceType: H, amount: 3_000 }), C.OK)

    world.tick()
    assert.equal(target.terminal.store.getUsedCapacity(H), 5_000)
    assert.equal(world.available(target.terminal, H), 2_000)
    assert.equal(world.shipments[0].amount, 1_500)
    assert.equal(world.available(target.terminal, world.Apollo.res.CAPACITY), 10_000)
})

test('limits each terminal to one outgoing action per tick and prioritizes lower stock', () => {
    const world = createWorld()
    const from = producer(world, 'W1N1')
    receiver(world, 'W2N1', { hydrogen: 2_000 })
    receiver(world, 'W3N1')

    world.tick()
    assert.deepEqual(world.shipments.map(({ to }) => to), ['W3N1'])
    assert.equal(world.marketModule.send('W1N1', 'W2N1', H, 100), C.ERR_TIRED)
    assert.equal(world.marketModule.deal('unused', 100, 'W1N1'), 'Terminal 仍在冷却')
    assert.equal(world.available(from.terminal, H), 2_000)
})

test('uses a refill target above the trigger and accounts for energy cargo and fees', () => {
    const world = createWorld()
    const from = producer(world, 'W1N1', { energy: 9_000 })
    world.register(world.addRoom('W20N1', { terminal: { [ENERGY]: 3_950 } }))

    world.tick()
    const [shipment] = world.shipments
    const fee = world.Game.market.calcTransactionCost(shipment.amount, shipment.from, shipment.to)
    assert.equal(shipment.resource, ENERGY)
    assert(shipment.amount > C.TERMINAL_MIN_SEND)
    assert(shipment.amount + fee <= 1_000)
    assert(shipment.amount + 1 + world.Game.market.calcTransactionCost(shipment.amount + 1, shipment.from, shipment.to) > 1_000)
    assert(world.available(from.terminal, ENERGY) >= world.allocation.energy.sendAbove)
})

test('mineral freight cannot spend the energy reserve', () => {
    const world = createWorld()
    const from = producer(world, 'W1N1', { energy: 8_500 })
    receiver(world, 'W20N1')

    world.tick()
    const [shipment] = world.shipments
    assert.equal(shipment.resource, H)
    assert(shipment.amount < world.allocation.mineral.receiveTarget)
    assert.equal(world.available(from.terminal, ENERGY), world.allocation.energy.sendAbove)
})

test('local energy suppresses imports only when the local route is ready', () => {
    for (const layoutReady of [true, false]) {
        const world = createWorld()
        producer(world, 'W1N1')
        const target = receiver(world, 'W2N1', { energy: 2_000, storage: { [ENERGY]: 350_000 } })
        target.layoutReady = layoutReady
        world.tick()
        assert.equal(world.shipments.some(({ resource }) => resource === ENERGY), !layoutReady)
    }
})

test('energy and minerals keep separate local jobs and completion signals', () => {
    const world = createWorld()
    const room = world.addRoom('W1N1', {
        terminal: { [ENERGY]: 2_000, [H]: 0 },
        storage: { [ENERGY]: 350_000, [H]: 8_000 }
    })
    world.register(room)
    world.tick()
    const queue = world.queues.get(room.name)
    assert.deepEqual(Array.from(queue, task => task.content[0].resourceType), [ENERGY, H])
    assert(queue.every(task => task.content.length === 1))
    assert.equal(world.marketModule.pendingTerminalFill(room.name, H), 2_000)
    assert.equal(world.marketModule.pendingTerminalFill(room.name, ENERGY), 48_000)
    assert.equal(world.available(room.storage, H), world.allocation.mineral.storageReserve)

    world.completeLocalMove(queue.find(task => task.content[0].resourceType === H))
    assert.equal(world.marketModule.pendingTerminalFill(room.name, H), 0)
    assert.equal(world.marketModule.pendingTerminalFill(room.name, ENERGY), 48_000)
    world.completeLocalMove(queue[0])
    assert.equal(world.marketModule.pendingTerminalFill(room.name, ENERGY), 0)
    world.tick()
    assert.deepEqual(Array.from(world.Memory._err ?? []), [])
})

test('moves a small cross-room delivery into Storage', () => {
    const world = createWorld()
    producer(world, 'W1N1', { hydrogen: 150 })
    const target = receiver(world, 'W2N1', { unload: true })

    world.tick()
    assert.equal(world.shipments[0].amount, 150)
    world.deliver(world.shipments[0])
    world.tick()
    const [move] = world.queues.get(target.name)
    assert.equal(move.fromId, target.terminal.id)
    assert.equal(move.toId, target.storage.id)
    assert.equal(move.content[0].amount, 150)
    world.completeLocalMove(move)
    assert.equal(world.available(target.storage, H), 150)
    assert.deepEqual(Array.from(world.Memory._err ?? []), [])
})

test('resumes timed allocation and settles a shipment after skipped ticks', () => {
    const world = createWorld()
    const from = producer(world, 'W1N1', { hydrogen: 150 })
    const target = receiver(world, 'W2N1')

    world.tick()
    const [first] = world.shipments
    const before = world.available(from.terminal, world.Apollo.res.CAPACITY)
    const fee = world.deliver(first)
    world.tick(world.Game.time + world.allocation.interval + 1)
    assert.equal(world.available(target.terminal, H), 150)
    assert.equal(world.available(from.terminal, world.Apollo.res.CAPACITY), before + first.amount + fee)

    const replacement = producer(world, 'W8N1', { hydrogen: 150 })
    const resumedAt = world.Game.time
    world.tick(resumedAt + world.allocation.interval - 1)
    assert.equal(world.shipments.length, 1)
    world.tick(resumedAt + world.allocation.interval)
    assert.equal(world.shipments[1].from, replacement.name)
    assert.equal(world.available(target.terminal, H), 150)
})

test('discovers a new room on the next scan without starting a second allocation process', () => {
    const world = createWorld()
    producer(world, 'W1N1')
    world.tick()
    const firstScan = world.Game.time
    assert.equal(world.shipments.length, 0)

    receiver(world, 'W2N1')
    world.tick(firstScan + 1)
    assert.equal(world.attempts.length, 0)
    world.tick(firstScan + world.allocation.interval)
    assert.equal(world.attempts.length, 1)
    assert.equal(world.shipments[0].to, 'W2N1')
})

test('runs overdue timers in order, continues on a throwing task, and schedules one recurrence', () => {
    const world = createWorld()
    const start = world.Game.time
    const order = []
    world.Apollo.timer.add(start + 2, () => { order.push('later') }, [], 'later')
    world.Apollo.timer.add(start + 1, () => { throw new Error('expected timer error') }, [], 'throws')
    world.Apollo.timer.add(start + 1, () => { order.push('periodic') }, [], 'periodic', 2)

    world.tick(start + 5)
    assert.deepEqual(order, ['periodic', 'later'])
    assert(world.logs.some(message => message.includes('expected timer error')))
    world.tick(start + 6)
    assert.deepEqual(order, ['periodic', 'later'])
    world.tick(start + 7)
    assert.deepEqual(order, ['periodic', 'later', 'periodic'])
})
