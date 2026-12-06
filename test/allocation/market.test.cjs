const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C } = require('./world.cjs')

const { RESOURCE_ENERGY: ENERGY, RESOURCE_HYDROGEN: H, RESOURCE_OXYGEN: O } = C

function roomsFor(world, sourceContents = {}, targetContents = {}) {
    const source = world.addRoom('W1N1', {
        mineral: H, terminal: { [ENERGY]: 12_000, [H]: 8_000, [O]: 6_000, ...sourceContents }
    })
    const target = world.addRoom('W3N1', {
        mineral: O, terminal: { [ENERGY]: 9_000, [O]: 6_000, ...targetContents }
    })
    return { source, target }
}

function send(world, { source, target }, resource = H, amount = 2_000) {
    return world.marketModule.send(source.name, target.name, resource, amount)
}

function fillHistory(time) {
    return Array.from({ length: 100 }, (_, index) => ({ description: `unrelated-${index}`, time }))
}

test('suppresses a queued purchase while a stocked producer cools, then restores it when the producer closes', () => {
    const world = createWorld()
    const { source, target } = roomsFor(world)
    world.Memory._market = { [target.name]: { buy: { [H]: 1_000 }, sell: {} } }
    source.terminal.cooldownUntil = world.Game.time + 20
    world.register(source)
    world.register(target)

    world.tick()
    const buys = world.Memory._market[target.name].buy
    assert.equal(buys[H], undefined)
    assert(!world.marketQueries.some(query => query.resourceType === H))
    const freeBefore = world.available(target.terminal, world.Apollo.res.CAPACITY)

    source.terminal.active = false
    world.tick()
    assert.equal(buys[H], world.allocation.mineral.receiveTarget)
    assert.equal(world.available(target.terminal, world.Apollo.res.CAPACITY), freeBefore - buys[H])
    world.tick()
    assert(world.marketQueries.some(query => query.resourceType === H))
})

test('disconnected routes leave procurement enabled when no other producer can deliver', () => {
    const world = createWorld()
    const { source, target } = roomsFor(world)
    source.terminal.result = C.ERR_NO_PATH
    world.register(source)
    world.register(target)

    world.tick()
    assert.equal(world.shipments.length, 0)
    assert.equal(world.available(source.terminal, H), 8_000)
    assert.equal(world.Memory._market[target.name].buy[H], world.allocation.mineral.receiveTarget)
})

test('releases automatic mineral sale reservations so internal allocation can use the stock', () => {
    const world = createWorld()
    const { source, target } = roomsFor(world)
    world.Memory._prod.terminal.sell = ['mineral']
    world.Memory._market = { [source.name]: { buy: {}, sell: { [H]: 8_000 } } }
    world.register(source)
    world.register(target)

    world.tick()
    assert.equal(world.Memory._market[source.name].sell[H], undefined)
    assert.equal(world.available(source.terminal, H), 8_000)
    assert(!world.marketQueries.some(query => query.type === C.ORDER_BUY && query.resourceType === H))

    world.tick(world.Game.time + world.allocation.interval)
    assert.equal(world.shipments[0].resource, H)
})

test('leaves automatic sales available when there is no internal receiver', () => {
    const world = createWorld()
    const { source } = roomsFor(world)
    world.Memory._prod.terminal.sell = ['mineral']
    world.register(source)

    world.tick()
    assert.equal(world.Memory._market[source.name].sell[H], 8_000)
})

test('rejects invalid, unaffordable and failed send intents without holding stock or capacity', () => {
    const world = createWorld()
    const pair = roomsFor(world, { [ENERGY]: 900 })
    const { source, target } = pair
    const free = target.terminal.store.getFreeCapacity()

    assert.equal(send(world, pair, H, 99), C.ERR_INVALID_ARGS)
    assert.equal(send(world, pair, ENERGY, 900), C.ERR_NOT_ENOUGH_RESOURCES)
    assert.equal(world.attempts.length, 0)

    source.terminal.result = C.ERR_NO_PATH
    assert.equal(send(world, pair, H, 500), C.ERR_NO_PATH)
    assert.equal(world.available(source.terminal, H), 8_000)
    assert.equal(world.available(source.terminal, ENERGY), 900)
    assert.equal(world.available(target.terminal, world.Apollo.res.CAPACITY), free)
})

for (const resource of [H, ENERGY]) {
    test(`settles a successful ${resource} shipment and its fee exactly once`, () => {
        const world = createWorld()
        const pair = roomsFor(world)
        const { source, target } = pair
        const { CAPACITY } = world.Apollo.res

        assert.equal(send(world, pair, resource), C.OK)
        assert.equal(world.available(target.terminal, CAPACITY), target.terminal.store.getFreeCapacity() - 2_000)
        world.deliver(world.shipments[0])
        world.tick()
        world.tick()

        for (const terminal of [source.terminal, target.terminal]) {
            assert.equal(world.available(terminal, CAPACITY), terminal.store.getFreeCapacity())
            assert.equal(world.available(terminal, ENERGY), terminal.store.getUsedCapacity(ENERGY))
            assert.equal(world.available(terminal, H), terminal.store.getUsedCapacity(H))
        }
        assert.deepEqual(Array.from(world.Memory._err ?? []), [])
    })
}

test('uses a partial inbound receipt when the outbound history is full, including Operate Terminal discount', () => {
    const world = createWorld()
    const pair = roomsFor(world)
    pair.source.terminal.effects.push({ effect: C.PWR_OPERATE_TERMINAL, level: 3, ticksRemaining: 10 })

    assert.equal(send(world, pair), C.OK)
    world.Game.market.outgoingTransactions = fillHistory(world.Game.time)
    const fee = world.deliver(world.shipments[0], { amount: 1_500, history: 'incoming' })
    world.tick()

    assert.equal(world.available(pair.source.terminal, H), 6_500)
    assert.equal(world.available(pair.source.terminal, ENERGY), 12_000 - fee)
    assert.equal(world.available(pair.target.terminal, H), 1_500)
    assert.equal(world.available(pair.target.terminal, world.Apollo.res.CAPACITY), pair.target.terminal.store.getFreeCapacity())
    assert.deepEqual(Array.from(world.Memory._err ?? []), [])
})

test('refunds a failed scheduled shipment when the receipt window covers the send tick', () => {
    const world = createWorld()
    const pair = roomsFor(world)

    assert.equal(send(world, pair), C.OK)
    world.Game.market.outgoingTransactions = fillHistory(world.Game.time - 1)
    world.Game.market.incomingTransactions = fillHistory(world.Game.time - 1)
    world.tick()

    assert.equal(world.available(pair.source.terminal, H), 8_000)
    assert.equal(world.available(pair.source.terminal, ENERGY), 12_000)
    assert.equal(world.available(pair.target.terminal, world.Apollo.res.CAPACITY), pair.target.terminal.store.getFreeCapacity())
})

test('keeps reservations if neither log can confirm a shipment', () => {
    const world = createWorld()
    const pair = roomsFor(world)

    assert.equal(send(world, pair), C.OK)
    world.Game.market.outgoingTransactions = fillHistory(world.Game.time)
    world.Game.market.incomingTransactions = fillHistory(world.Game.time)
    world.deliver(world.shipments[0], { amount: 1_500, history: 'none' })
    world.tick()

    assert.equal(world.available(pair.source.terminal, H), 6_000)
    assert.equal(world.available(pair.target.terminal, H), 0)
    assert.equal(world.available(pair.target.terminal, world.Apollo.res.CAPACITY), pair.target.terminal.store.getFreeCapacity() - 500)
    assert(world.logs.some(message => message.includes('保留预留')))
    assert.deepEqual(Array.from(world.Memory._err ?? []), [])
})
