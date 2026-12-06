import { Apollo as A, ProcId } from '@/framework/apollo'
import { creepModule as C } from '@/modules/creep'

const MIN_BORROW_LIFETIME = 80
const MIN_CARRIER_LIFETIME = 3
const CARRIER = 'safeModeCarrier'
const CARRY_PARTS = Math.ceil(SAFE_MODE_COST / CARRY_CAPACITY)
const MOVE_PARTS = 5
const G = RESOURCE_GHODIUM
const processes = new Map<string, ProcId>()

export function registerSafeMode() {
    C.design(CARRIER, {
        body: [...Array<BodyPartConstant>(CARRY_PARTS).fill(CARRY), ...Array<BodyPartConstant>(MOVE_PARTS).fill(MOVE)],
        amount: 1,
        strict: true
    })
    A.proc.trigger('after', StructureController.prototype, 'activateSafeMode', (result, controller: StructureController) => {
        const pid = processes.get(controller.room?.name)
        return result === OK && pid !== undefined ? [pid] : []
    })
}

function roomStores(room: Room) {
    return [room.storage, room.terminal].filter(store => store?.my)
}

function moveGhodium(creep: Creep, building: StructureStorage | StructureTerminal, amount: number, withdraw: boolean) {
    const result = withdraw ? creep.withdraw(building, G, amount) : creep.transfer(building, G, amount)
    if ( result === ERR_NOT_IN_RANGE ) return creep.moveTo(building, { range: 1 })
    if ( result !== OK ) return result

    const id = building.id
    const reserved = withdraw ? G : A.res.CAPACITY
    const received = withdraw ? A.res.CAPACITY : G
    A.res.request({ id, resourceType: reserved, amount })
    A.timer.add(Game.time + 1, () => {
        if ( Game.getObjectById(id) ) A.res.signal(id, received, amount)
    }, [], 'Safe mode Ghodium')
    return OK
}

export function issueSafeMode(roomName: string) {
    const existing = processes.get(roomName)
    if ( existing !== undefined ) {
        A.proc.wakeSleeping(existing)
        return
    }
    let name: string
    let returning = false

    const waitForGhodium = () => A.res.waitForStoreIncrease(roomName, G)
    const release = () => {
        if ( name ) {
            if ( Game.creeps[name] ) C.release(name)
            else C.cancel(name)
        }
        name = undefined
        returning = false
    }

    const controller = Game.rooms[roomName]?.controller
    const pid = A.proc.createProc([() => {
        const room = Game.rooms[roomName]
        const controller = room?.controller
        if ( !controller?.my ) {
            release()
            return A.proc.STOP_SLEEP
        }
        if ( name && !Game.creeps[name] ) release()

        const missing = controller.safeModeAvailable < controller.level
        if ( !missing && !name ) return A.proc.STOP_SLEEP
        const stores = roomStores(room)
        const supplies = stores.map(store => ({ store, amount: A.res.query(store.id, G) }))
            .filter(source => source.amount > 0)
        const available = supplies.reduce((total, source) => total + source.amount, 0)

        if ( !name ) {
            if ( available < SAFE_MODE_COST ) return waitForGhodium()
            name = C.tryAcquire(roomName, creep =>
                creep.memory.spawnType === 'transferer' &&
                creep.ticksToLive >= MIN_BORROW_LIFETIME && creep.getActiveBodyparts(MOVE) > 0 &&
                creep.store.getFreeCapacity(G) >= SAFE_MODE_COST, supplies[0].store.pos)
            if ( !name ) {
                const result = C.acquire(CARRIER, roomName, acquired => name = acquired)
                if ( result !== OK ) return result
                if ( !name ) return waitForGhodium()
            }
        }

        const creep = Game.creeps[name]
        const held = creep.store.getUsedCapacity(G)
        const tooLateToWithdraw = creep.ticksToLive === MIN_CARRIER_LIFETIME && held < SAFE_MODE_COST
        if ( creep.ticksToLive < MIN_CARRIER_LIFETIME || (tooLateToWithdraw && !held) ) {
            release()
            return A.proc.OK_STOP_CURRENT
        }
        if ( !missing || tooLateToWithdraw || held + available < SAFE_MODE_COST ||
            held + creep.store.getFreeCapacity(G) < SAFE_MODE_COST )
            returning = true

        if ( returning ) {
            if ( held === 0 ) {
                release()
                return missing ? waitForGhodium() : A.proc.STOP_SLEEP
            }
            for ( const store of stores ) {
                const amount = Math.min(held, A.res.query(store.id, A.res.CAPACITY))
                if ( amount && moveGhodium(creep, store, amount, false) === OK ) return A.proc.OK_STOP_CURRENT
            }
            const releaseTick = Game.time + creep.ticksToLive - MIN_CARRIER_LIFETIME + 1
            return A.res.waitForStoreIncrease(roomName, A.res.CAPACITY, releaseTick)
        }

        if ( held < SAFE_MODE_COST ) {
            for ( const { store, amount } of supplies ) {
                if ( moveGhodium(creep, store, Math.min(amount, SAFE_MODE_COST - held), true) === OK )
                    return A.proc.OK_STOP_CURRENT
            }
            returning = true
            return A.proc.OK_STOP_CURRENT
        }

        const result = creep.generateSafeMode(controller)
        if ( result === ERR_NOT_IN_RANGE ) {
            if ( creep.moveTo(controller, { range: 1 }) === ERR_NO_PATH ) returning = true
        } else if ( result !== OK ) returning = true
        return A.proc.OK_STOP_CURRENT
    }], `${roomName} => Safe mode reserve`, !controller?.my || controller.safeModeAvailable >= controller.level, roomName)
    processes.set(roomName, pid)
}
