const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C } = require('./world.cjs')

const DIRECTIONS = [null, [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]

class CostMatrix {
    constructor(data = new Uint8Array(2_500)) { this.data = data }
    get(x, y) { return this.data[y * 50 + x] }
    set(x, y, cost) { this.data[y * 50 + x] = cost }
    clone() { return new CostMatrix(this.data.slice()) }
}

function setup() {
    const world = createWorld({ creepModule: { isIdle: creep => creep.idle } })
    const intents = new Map()
    const floor = new Set(['10,10', '11,10', '12,10'])

    class Position {
        constructor(x, y, roomName = 'W1N1') { Object.assign(this, { x, y, roomName }) }
        key() { return `${this.x},${this.y}` }
        isEqualTo(other) { return this.key() === other.key() && this.roomName === other.roomName }
        getRangeTo(other) { return Math.max(Math.abs(this.x - other.x), Math.abs(this.y - other.y)) }
        isNearTo(x, y) { return this.getRangeTo({ x, y }) <= 1 }
        getDirectionTo(pos, y) {
            if (typeof pos === 'number') pos = { x: pos, y }
            return DIRECTIONS.findIndex(offset => offset && offset[0] === Math.sign(pos.x - this.x) && offset[1] === Math.sign(pos.y - this.y))
        }
        lookFor(type) {
            assert.equal(type, C.LOOK_CREEPS)
            return Object.values(world.Game.creeps).filter(creep => this.isEqualTo(creep.pos))
        }
        look() {
            return [{ type: C.LOOK_TERRAIN, terrain: floor.has(this.key()) ? 'plain' : 'wall' },
                ...this.lookFor(C.LOOK_CREEPS).map(creep => ({ type: C.LOOK_CREEPS, creep }))]
        }
    }

    class Creep {
        my = true
        memory = {}
        fatigue = 0

        constructor(name, x, idle) {
            Object.assign(this, { id: name, name, idle, pos: new Position(x, 10) })
            world.Game.creeps[name] = this
        }
        move(direction) {
            if (this.fatigue) return C.ERR_TIRED
            const [dx, dy] = DIRECTIONS[direction]
            intents.set(this.name, new Position(this.pos.x + dx, this.pos.y + dy))
            return C.OK
        }
        moveTo(target, second, options) {
            const position = typeof target === 'number' ? new Position(target, second) : target
            const opts = typeof target === 'number' ? options : second
            if (this.pos.isEqualTo(position)) return C.OK
            const matrix = opts?.costCallback?.(position.roomName, new CostMatrix())
            if (matrix?.get(position.x, position.y) === 255) return C.ERR_NO_PATH
            if (!opts?.ignoreCreeps && position.lookFor(C.LOOK_CREEPS).length) return C.ERR_NO_PATH
            return this.move(this.pos.getDirectionTo(position))
        }
        cancelOrder(method) {
            assert.equal(method, 'move')
            return intents.delete(this.name) ? C.OK : C.ERR_NOT_FOUND
        }
    }

    const searches = []
    const resolve = world.enableCreepSwaps(Creep, Position, {
        CostMatrix,
        search(origin, goal, options) {
            searches.push({ costs: options.roomCallback(origin.roomName), otherRoom: options.roomCallback('W2N1'), maxRooms: options.maxRooms })
            return { path: [], ops: 0, cost: 0, incomplete: true }
        }
    })
    return {
        world, Creep, Position, intents, floor, searches,
        tick() {
            resolve()
            const moving = [...intents].filter(([, target]) => floor.has(target.key()) &&
                target.lookFor(C.LOOK_CREEPS).every(blocker => intents.has(blocker.name)))
            assert.equal(new Set(moving.map(([, pos]) => pos.key())).size, moving.length)
            for (const [name, pos] of moving) world.Game.creeps[name].pos = pos
            intents.clear()
            world.Game.time++
        }
    }
}

function addPerimeter(world, Position) {
    const room = world.addRoom('W1N1')
    const ramparts = []
    for (let y = 10; y <= 20; y++) {
        for (let x = 10; x <= 20; x++) {
            if (x === 10 || x === 20 || y === 10 || y === 20) {
                ramparts.push({ id: `rampart:${x},${y}`, structureType: C.STRUCTURE_RAMPART, pos: new Position(x, y), my: true, isPublic: false })
            }
        }
    }
    room.getTerrain = () => ({ get: () => 0 })
    const getObjectById = world.Game.getObjectById
    world.Game.getObjectById = id => ramparts.find(rampart => rampart.id === id) ?? getObjectById(id)
    room.lookForAt = (type, x, y) => ramparts.filter(rampart => rampart.pos.x === x && rampart.pos.y === y)
    world.setPlannedPerimeter(room.name, ramparts.map(rampart => rampart.pos))
    return ramparts
}

test('safe move treats the perimeter as level 1 and keeps three tiles inside it at level 2', () => {
    const { world, Creep, Position } = setup()
    addPerimeter(world, Position)
    const creep = new Creep('worker', 10, false)
    creep.pos = new Position(10, 15)

    assert.equal(creep.moveTo(9, 15), C.OK)
    creep.cancelOrder('move')
    assert.equal(creep.moveTo(9, 15, { safeMove: 1 }), C.ERR_NO_PATH)
    assert.equal(creep.moveTo(11, 15, { safeMove: 1 }), C.OK)
    assert.equal(creep.moveTo(11, 15, { safeMove: 2 }), C.ERR_NO_PATH)

    creep.pos = new Position(13, 15)
    assert.equal(creep.moveTo(12, 15, { safeMove: 2, costCallback: () => new CostMatrix() }), C.ERR_NO_PATH)
    assert.equal(world.travelTo(creep, new Position(12, 15), { safeMove: 2 }), C.ERR_NO_PATH)
    assert.equal(world.travelTo(creep, new Position(14, 15), { safeMove: 2 }), C.OK)
    assert.equal(world.travelTo(creep, new Position(14, 15, 'W2N1'), { safeMove: 1 }), C.ERR_NO_PATH)
})

test('safe move refuses a room without a plan or with a public perimeter rampart', () => {
    const { world, Creep, Position, tick } = setup()
    const creep = new Creep('worker', 13, false)
    creep.pos = new Position(13, 15)
    assert.equal(creep.moveTo(14, 15, { safeMove: 1 }), C.ERR_NO_PATH)

    const ramparts = addPerimeter(world, Position)
    tick()
    assert.equal(creep.moveTo(14, 15, { safeMove: 1 }), C.OK)
    creep.cancelOrder('move')
    ramparts[0].isPublic = true
    tick()
    assert.equal(creep.moveTo(14, 15, { safeMove: 1 }), C.ERR_NO_PATH)
})

test('lazily caches safe areas across ticks and changes to built ramparts', () => {
    const { world, Creep, Position, tick } = setup()
    const ramparts = addPerimeter(world, Position)
    const room = world.Game.rooms.W1N1
    let calculations = 0
    let tileLookups = 0
    const getTerrain = room.getTerrain
    const lookForAt = room.lookForAt
    room.getTerrain = () => { calculations++; return getTerrain() }
    room.lookForAt = (...args) => { tileLookups++; return lookForAt(...args) }
    const creep = new Creep('worker', 13, false)
    creep.pos = new Position(13, 15)
    const move = safeMove => {
        const result = creep.moveTo(14, 15, { safeMove })
        creep.cancelOrder('move')
        return result
    }

    assert.equal(move(0), C.OK)
    assert.equal(calculations, 0)
    assert.equal(tileLookups, 0)
    assert.equal(move(1), C.OK)
    assert.equal(calculations, 1)
    assert.equal(tileLookups, ramparts.length)
    tick()
    assert.equal(move(2), C.OK)
    assert.equal(calculations, 1)
    assert.equal(tileLookups, ramparts.length)

    const gap = ramparts.shift()
    tick()
    assert.equal(move(1), C.ERR_NO_PATH)
    ramparts.push({ ...gap, id: 'rebuilt' })
    tick()
    assert.equal(move(2), C.OK)
    assert.equal(calculations, 1)
    assert.equal(tileLookups, ramparts.length + 2)

    world.setPlannedPerimeter(room.name, ramparts.slice(1).map(rampart => rampart.pos))
    tick()
    assert.equal(move(1), C.ERR_NO_PATH)
    assert.equal(calculations, 2)
    tick()
    assert.equal(move(1), C.ERR_NO_PATH)
    assert.equal(calculations, 2)
})

test('Traveler applies safe areas and work positions after user path costs', () => {
    const { world, Creep, Position, searches } = setup()
    addPerimeter(world, Position)
    const creep = new Creep('worker', 15, false)
    creep.pos = new Position(15, 15)
    world.reserveWorkPosition(new Position(16, 15), 'quickFiller0')

    world.findTravelPath(creep.pos, new Position(18, 15), {
        safeMove: 2, ignoreStructures: true, ignoreCreeps: true, roomCallback: () => new CostMatrix()
    }, creep)
    const [{ costs, otherRoom, maxRooms }] = searches
    assert.equal(costs.get(12, 15), 255)
    assert.equal(costs.get(13, 15), 0)
    assert.equal(costs.get(16, 15), 255)
    assert.equal(otherRoom, false)
    assert.equal(maxRooms, 1)
})

test('safe move requires an enclosed area even when every planned tile has a rampart', () => {
    const { world, Creep, Position } = setup()
    const ramparts = addPerimeter(world, Position)
    ramparts.splice(ramparts.findIndex(rampart => rampart.pos.isEqualTo(new Position(10, 15))), 1)
    world.setPlannedPerimeter('W1N1', ramparts.map(rampart => rampart.pos))
    const creep = new Creep('worker', 13, false)
    creep.pos = new Position(13, 15)
    assert.equal(creep.moveTo(14, 15, { safeMove: 1 }), C.ERR_NO_PATH)
})

test('registered work tiles admit only the role from that room and cannot be entered by a swap', () => {
    const { world, Creep, Position, tick } = setup()
    world.reserveWorkPosition(new Position(10, 10), 'centralTransferer')
    const owner = new Creep('central', 10, false)
    const other = new Creep('worker', 11, true)
    owner.memory = { spawnType: 'centralTransferer', spawnRoomName: 'W1N1' }
    other.memory = { spawnType: 'centralTransferer', spawnRoomName: 'W2N1' }

    assert.equal(other.moveTo(10, 10), C.ERR_NO_PATH)
    assert.equal(other.move(C.LEFT), C.ERR_INVALID_ARGS)
    owner.move(C.RIGHT)
    tick()
    assert.deepEqual([owner.pos.x, other.pos.x], [10, 11])

    owner.pos = new Position(9, 10)
    assert.equal(owner.moveTo(10, 10), C.OK)
    assert.equal(world.travelTo(other, new Position(10, 10)), C.ERR_NO_PATH)
})

test('other roles cannot spawn onto a reserved work tile', () => {
    const { world, Position } = setup()
    world.reserveWorkPosition(new Position(10, 10), 'quickFiller0')
    const spawnPos = new Position(11, 10)

    assert(!world.spawnDirections(spawnPos, 'worker', 'W1N1').includes(C.LEFT))
    assert(!world.spawnDirections(spawnPos, 'quickFiller0', 'W2N1').includes(C.LEFT))
    assert.equal(world.spawnDirections(spawnPos, 'quickFiller0', 'W1N1'), undefined)
})

test('a swap cannot force a creep out of its chosen safe area', () => {
    const { world, Creep, Position, floor, tick } = setup()
    addPerimeter(world, Position)
    floor.add('12,15').add('13,15')
    const outside = new Creep('outside', 12, false)
    const inside = new Creep('inside', 13, true)
    outside.pos = new Position(12, 15)
    inside.pos = new Position(13, 15)

    assert.equal(inside.moveTo(13, 15, { safeMove: 2 }), C.OK)
    outside.move(C.RIGHT)
    tick()
    assert.deepEqual([outside.pos.x, inside.pos.x], [12, 13])
})

test('native moveTo can cross an idle creep in a blocked corridor', () => {
    const { Creep, tick } = setup()
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, true)

    assert.equal(a.moveTo(11, 10, { ignoreCreeps: false }), C.ERR_NO_PATH)
    assert.equal(a.moveTo(11, 10), C.OK)
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [11, 10])
})

test('does not move an assigned blocker or override its own movement', () => {
    const { Creep, tick } = setup()
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, false)

    a.move(C.RIGHT)
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [10, 11])

    a.move(C.RIGHT)
    b.move(C.RIGHT)
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [11, 12])
})

test('preserves a reciprocal swap and stops it from bouncing back on the same tiles', () => {
    const { Creep, tick, floor } = setup()
    floor.add('11,11')
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, false)

    a.move(C.RIGHT)
    b.move(C.LEFT)
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [11, 10])

    for (let i = 0; i < 2; i++) {
        a.move(C.LEFT)
        b.move(C.RIGHT)
        tick()
        assert.deepEqual([a.pos.x, b.pos.x], [11, 10])
    }

    a.move(C.BOTTOM)
    tick()
    a.move(C.TOP_LEFT)
    b.move(C.BOTTOM_RIGHT)
    tick()
    assert.equal(a.pos.key(), '10,10')
    assert.equal(b.pos.key(), '11,11')
})

test('uses a free side tile instead of reversing an idle creep swap', () => {
    const { Creep, tick, floor } = setup()
    floor.add('10,9')
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, true)

    a.move(C.RIGHT)
    tick()
    a.move(C.LEFT)
    tick()

    assert.equal(a.pos.key(), '10,10')
    assert.equal(b.pos.key(), '10,9')
})

test('holds the new positions when an idle blocker has no free side tile', () => {
    const { Creep, tick } = setup()
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, true)

    a.move(C.RIGHT)
    tick()
    a.move(C.LEFT)
    tick()

    assert.deepEqual([a.pos.x, b.pos.x], [11, 10])
})

test('retries a swap after the idle blocker recovers from fatigue', () => {
    const { Creep, tick } = setup()
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, true)

    b.fatigue = 1
    a.move(C.RIGHT)
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [10, 11])

    b.fatigue = 0
    a.move(C.RIGHT)
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [11, 10])
})

test('a canceled movement does not displace an idle blocker', () => {
    const { Creep, tick } = setup()
    const a = new Creep('a', 10, false)
    const b = new Creep('b', 11, true)

    a.move(C.RIGHT)
    a.cancelOrder('move')
    tick()
    assert.deepEqual([a.pos.x, b.pos.x], [10, 11])
})
