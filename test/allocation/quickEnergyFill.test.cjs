const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C, Store } = require('./world.cjs')

test('quick fill resumes when container energy arrives after a partial order', () => {
    const world = createWorld()
    const room = world.addRoom('W1N1')
    function building(id, type, x, y, energy, capacity) {
        return world.registerStructure({
            id, structureType: type, pos: { x, y, roomName: room.name },
            store: new Store({ [C.RESOURCE_ENERGY]: energy }, capacity)
        })
    }
    const left = building('left', C.STRUCTURE_CONTAINER, 11, 13, 75, 2_000)
    const right = building('right', C.STRUCTURE_CONTAINER, 15, 13, 0, 2_000)
    const link = building('link', C.STRUCTURE_LINK, 13, 13, 0, 800)
    const extension = building('extension', C.STRUCTURE_EXTENSION, 12, 11, 0, 200)
    const structures = [left, right, link, extension]
    room.lookForAt = (kind, x, y) => structures.filter(s => s.pos.x === x && s.pos.y === y)
    room.lookForAtArea = (kind, top, left, bottom, right) => structures.filter(({ pos }) =>
        pos.x >= left && pos.x <= right && pos.y >= top && pos.y <= bottom).map(structure => ({ structure }))
    world.startQuickFill(room)
    const scanner = () => world.Apollo.proc.inspectRooms().find(proc => proc.description.endsWith('Quick Filling (Left)'))

    world.tick()
    assert.equal(world.available(left, C.RESOURCE_ENERGY), 0)
    assert.equal(scanner().state, 'Stuck')

    left.store.change(C.RESOURCE_ENERGY, 125)
    world.Apollo.res.signal(left.id, C.RESOURCE_ENERGY, 125)
    world.tick()
    assert.equal(world.available(left, C.RESOURCE_ENERGY), 0)
    assert.equal(scanner().state, 'Sleep')
})
