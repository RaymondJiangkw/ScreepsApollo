const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createWorld, C, Store } = require('./world.cjs')

const ENERGY = C.RESOURCE_ENERGY
const LOAD = 100

function setup() {
    let worker
    let ready = true
    const world = createWorld({
        creepModule: {
            acquire(type, roomName, assign) {
                assert.equal(type, 'centralTransferer')
                assert.equal(roomName, worker.pos.roomName)
                assert(ready, '搬运工应在选中下一个任务的 tick 可用')
                ready = false
                assign(worker.name)
                return C.OK
            },
            release(name, notMove) {
                assert.equal(name, worker.name)
                assert.equal(notMove, true)
                assert.equal(ready, false)
                world.Apollo.timer.add(world.Game.time + 1, () => { ready = true }, [], '搬运工重新就绪')
                return C.OK
            }
        }
    })
    const room = world.addRoom('W1N1', { storage: { [ENERGY]: 400_000 }, fixtureQueue: false })
    const nuker = world.addNuker(room)
    room.storage.structureType = C.STRUCTURE_STORAGE
    room.terminal.structureType = C.STRUCTURE_TERMINAL
    room.lookForAt = (type, pos) => [room.storage, room.terminal, nuker].filter(structure =>
        type === C.LOOK_STRUCTURES && structure.pos.x === pos.x && structure.pos.y === pos.y)

    const actions = []
    let pendingAction
    function moveResource(action, source, target, resourceType, amount) {
        assert.equal(pendingAction, undefined, '同一 tick 只提交一次搬运动作')
        assert(source.store.getUsedCapacity(resourceType) >= amount)
        assert(target.store.getFreeCapacity(resourceType) >= amount)
        actions.push({ tick: world.Game.time, action, source: source.id, target: target.id, amount })
        pendingAction = () => {
            source.store.change(resourceType, -amount)
            target.store.change(resourceType, amount)
        }
        return C.OK
    }

    worker = {
        name: 'centralTransferer', id: 'centralTransferer', pos: { x: 12, y: 12, roomName: room.name },
        hits: 100, hitsMax: 100, ticksToLive: 1_000, store: new Store({}, LOAD),
        withdraw(source, resourceType, amount) { return moveResource('withdraw', source, this, resourceType, amount) },
        transfer(target, resourceType, amount) { return moveResource('transfer', this, target, resourceType, amount) }
    }
    world.Game.creeps[worker.name] = worker
    world.issueCentralTransfer(room.name)

    const { res } = world.Apollo
    return {
        world, room, nuker, actions,
        queue(target, amount, priority, callback) {
            assert.equal(res.request([
                { id: room.storage.id, resourceType: ENERGY, amount },
                { id: target.id, resourceType: res.describeCapacity(target, ENERGY), amount }
            ]), C.OK)
            world.transferModule.transfer(room.storage.id, target.id, ENERGY, amount, { priority, callback })
        },
        tick() {
            pendingAction?.()
            pendingAction = undefined
            world.tick()
        }
    }
}

for (const [label, priority] of [['higher-priority', 'PRIORITY_IMPORTANT'], ['same-priority', 'PRIORITY_CASUAL']]) {
    test(`lets a queued ${label} job take the next load without an idle tick`, () => {
        const { world, room, nuker, actions, queue, tick } = setup()
        const completions = []
        const { transferModule: T } = world
        tick() // Register the planned structures in the actual CentralTransfer queue.

        queue(nuker, LOAD * 2, T.PRIORITY_CASUAL, () => completions.push(['nuker', world.Game.time]))
        tick() // First withdrawal starts before the other task is queued.
        queue(room.terminal, LOAD, T[priority], () => completions.push(['terminal', world.Game.time]))
        for (let i = 0; i < 6; i++) tick()

        assert.deepEqual(actions.map(({ action, target, amount }) => [action, target, amount]), [
            ['withdraw', 'centralTransferer', LOAD],
            ['transfer', nuker.id, LOAD],
            ['withdraw', 'centralTransferer', LOAD],
            ['transfer', room.terminal.id, LOAD],
            ['withdraw', 'centralTransferer', LOAD],
            ['transfer', nuker.id, LOAD]
        ])
        assert.deepEqual(actions.map(({ tick }) => tick), actions.map((_, index) => actions[0].tick + index))
        assert.deepEqual(completions, [['terminal', actions[3].tick + 1], ['nuker', actions[5].tick + 1]])
        assert.equal(world.available(nuker, ENERGY), LOAD * 2)
        assert.equal(world.available(room.terminal, ENERGY), LOAD)
    })
}
