import { Apollo as A } from '@/framework/apollo'
import { planModule as P } from '@/modules/plan'
import { getTransferUnit, transferModule as T } from '@/modules/transfer'
import { assertWithMsg } from '@/utils'

const fuel = [
    { resourceType: RESOURCE_ENERGY, capacity: A.res.CAPACITY_ENERGY, amount: NUKER_ENERGY_CAPACITY },
    { resourceType: RESOURCE_GHODIUM, capacity: A.res.CAPACITY_MINERAL, amount: NUKER_GHODIUM_CAPACITY }
] as const
const issuedRooms = new Set<string>()

export function registerNukerFill() {
    const pendingLaunches = new Set<Id<StructureNuker>>()
    A.proc.trigger('after', StructureNuker.prototype, 'launchNuke', (result, nuker: StructureNuker) => {
        if ( result !== OK ) return []
        const id = nuker.id
        if ( !issuedRooms.has(nuker.pos.roomName) || pendingLaunches.has(id) ) return []

        const spent = A.res.request(fuel.map(({ resourceType, amount }) => ({ id, resourceType, amount })))
        assertWithMsg(spent === OK, `核弹井 ${id} 发射后扣除燃料失败`)
        if ( spent !== OK ) return []

        pendingLaunches.add(id)
        A.timer.add(Game.time + 1, () => {
            pendingLaunches.delete(id)
            for ( const { capacity, amount } of fuel ) A.res.signal(id, capacity, amount)
        }, [], '发射后归还核弹井空位')
        return []
    })
}

export function issueNukerFill(roomName: string) {
    if ( issuedRooms.has(roomName) ) return
    const [{ pos }] = P.plan(roomName, 'unit', 'centralTransfer').structures[STRUCTURE_NUKER]

    for ( const { resourceType, capacity } of fuel ) {
        let nukerId: Id<StructureNuker>
        A.proc.createProc([
            () => P.exist(roomName, 'centralTransfer', 'nuker'),
            ['waitCapacity', () => {
                if ( !Game.rooms[roomName]?.controller?.my ) return [A.proc.STOP_ERR, `房间 ${roomName} 找不到己方控制器`]

                const nuker = pos.lookFor(LOOK_STRUCTURES).find((structure): structure is StructureNuker =>
                    structure.structureType === STRUCTURE_NUKER && (structure as StructureNuker).my)
                if ( !nuker ) return [A.proc.STOP_ERR, `房间 ${roomName} 的规划位置找不到己方核弹井`]

                nukerId = nuker.id
                return A.res.request({ id: nukerId, resourceType: capacity, amount: { lowerbound: 1, request: 0 } })
            }],
            () => {
                const room = Game.rooms[roomName]
                if ( !room?.controller?.my || !Game.getObjectById(nukerId) ) return [A.proc.OK_STOP_CUSTOM, 'waitCapacity']

                const missing = A.res.query(nukerId, capacity)
                if ( missing === 0 ) return [A.proc.OK_STOP_CUSTOM, 'waitCapacity']

                const storage = room.storage
                if ( !storage?.my ) {
                    const exists = P.exist(roomName, 'centralTransfer', 'storage')
                    if ( exists !== OK ) return exists
                    return [A.proc.STOP_ERR, `房间 ${roomName} 找不到己方仓库`]
                }

                const amount = Math.min(missing, A.res.query(storage.id, resourceType))
                const lowerbound = Math.min(missing, getTransferUnit(room.controller.level))
                if ( amount < lowerbound ) {
                    return A.res.request({ id: storage.id, resourceType, amount: { lowerbound, request: 0 } })
                }

                const reserved = A.res.request([
                    { id: storage.id, resourceType, amount },
                    { id: nukerId, resourceType: capacity, amount }
                ])
                const error = `房间 ${roomName} 的核弹井 ${nukerId} 预留 ${amount} ${resourceType} 失败`
                assertWithMsg(reserved === OK, error)
                if ( reserved !== OK ) return [A.proc.STOP_ERR, error]

                T.transfer(storage.id, nukerId, resourceType, amount, { priority: T.PRIORITY_CASUAL })
                return [A.proc.OK_STOP_CUSTOM, 'waitCapacity']
            }
        ], `${roomName} => Nuker fill (${resourceType})`, false, roomName)
    }
    issuedRooms.add(roomName)
}
