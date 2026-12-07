/**
 * 极速升级模块
 */

import { Apollo as A } from "@/framework/apollo"
import { planModule as P } from "@/modules/plan"
import { creepModule as C } from "@/modules/creep"
import { transferModule as T } from "@/modules/transfer"
import { labModule as L } from "./labManage"
import { assertWithMsg, calcBodyEffectiveness, countBoostableBodyParts, getAvailableSurroundingPos, getFileNameAndLineNumber, log, LOG_ERR } from "@/utils"
import { issueBuildStructureProc } from "./buildStructure"
import { getEnergy } from "./shared"

const RCL8_DOWNGRADE_LIMIT = CONTROLLER_DOWNGRADE[8]
const RCL8_UPGRADE_THRESHOLD = Math.floor(RCL8_DOWNGRADE_LIMIT * 0.1)

/** 管理 Controller 附近的建筑 */
type ControllerRelevantStructures = {
    [ STRUCTURE_CONTAINER ]: { pos: Pos, id: Id<StructureContainer> }, 
    [ STRUCTURE_LINK ]: { pos: Pos, id: Id<StructureLink> }
}
class ControllerUnit {
    #planContainerPos(controllerId: Id<StructureController>): Pos {
        const controller = Game.getObjectById(controllerId)
        const choice = getAvailableSurroundingPos(controller.pos).filter(p => P.isAvailable(p, { onRoad: true }))[0]
        if ( !choice ) log(LOG_ERR, `无法为 ${controllerId} 找到合适的 Container 位置`)
        return choice
    }

    #planLinkPos(controllerId: Id<StructureController>, containerPos: Pos): Pos {
        if ( !containerPos ) return null
        const choice = getAvailableSurroundingPos(containerPos).filter(p => P.isAvailable(p, { offRoad: true }))[0]
        if ( !choice ) log(LOG_ERR, `无法为 ${controllerId} 找到合适的 Link 位置`)
        return choice
    }

    isControllerFit(controllerId: Id<StructureController>): boolean {
        const info = this.getController2Structure(controllerId)
        return (info[STRUCTURE_CONTAINER].pos && info[STRUCTURE_LINK].pos) ? true : false
    }

    getController2Structure(controllerId: Id<StructureController>): ControllerRelevantStructures {
        if ( !('_controller2structure' in Memory) ) (Memory as any)._controller2structure = {}
        if ( !(controllerId in (Memory as any)._controller2structure) ) {
            const containerPos = this.#planContainerPos(controllerId)
            const linkPos = this.#planLinkPos(controllerId, containerPos);
            (Memory as any)._controller2structure[controllerId] = {
                [ STRUCTURE_CONTAINER ]: { pos: containerPos, id: null }, 
                [ STRUCTURE_LINK ]: { pos: linkPos, id: null }, 
            }
        }
        return (Memory as any)._controller2structure[controllerId]
    }
}

const controllerUnit = new ControllerUnit()

function issueUpgradeProc(roomName: string) {
    let workerName = null
    let restoringDowngrade = false
    let upgradesRemaining = Infinity

    function checkUpgrade() {
        const controller = Game.rooms[roomName]?.controller
        if ( controller?.my && controller.level < 8 ) {
            restoringDowngrade = false
            return A.proc.OK
        }

        const ticks = controller?.ticksToDowngrade ?? RCL8_DOWNGRADE_LIMIT
        if ( controller?.my && ticks < RCL8_DOWNGRADE_LIMIT && (ticks <= RCL8_UPGRADE_THRESHOLD || restoringDowngrade) ) {
            restoringDowngrade = true
            return A.proc.OK
        }

        restoringDowngrade = false
        if ( workerName ) {
            if ( Game.creeps[workerName] ) C.release(workerName)
            else C.cancel(workerName)
            workerName = null
        }
        if ( !controller?.my ) return [A.proc.STOP_ERR, `房间 ${roomName} 找不到己方控制器`] as [typeof A.proc.STOP_ERR, string]
        return [A.proc.STOP_SLEEP, ticks - RCL8_UPGRADE_THRESHOLD] as [typeof A.proc.STOP_SLEEP, number]
    }

    function gotoController(name: string) {
        const creep = Game.creeps[name]
        /** 检测到错误, 立即释放资源 */
        if ( !creep || creep.hits < creep.hitsMax ) {
            C.cancel(name)
            workerName = null
            return [A.proc.STOP_ERR, `Creep [${name}] 无法找到`] as [ typeof A.proc.STOP_ERR, string ]
        }

        /** 最后几秒, 撤离 */
        if ( creep.ticksToLive < 3 ) {
            if ( creep.pos.lookFor(LOOK_STRUCTURES).filter(s => s.structureType === STRUCTURE_CONTAINER || s.structureType === STRUCTURE_ROAD).length > 0 )
                creep.travelTo( creep.pos, { flee: true, ignoreCreeps: false, range: 1, avoidStructureTypes: [ STRUCTURE_CONTAINER ] } )
            return A.proc.OK_STOP_CURRENT
        }

        const controller = Game.rooms[roomName]?.controller
        if ( !controller?.my ) return [A.proc.OK_STOP_CUSTOM, 'check'] as [typeof A.proc.OK_STOP_CUSTOM, string]
        /** 已经接近 Controller */
        if ( creep.pos.roomName === roomName && creep.pos.getRangeTo(controller) <= 3 ) {
            // 游戏按成功升级的 tick 恢复固定的降级计时。
            upgradesRemaining = restoringDowngrade
                ? Math.ceil((RCL8_DOWNGRADE_LIMIT - controller.ticksToDowngrade) / CONTROLLER_DOWNGRADE_RESTORE)
                : Infinity
            return A.proc.OK
        }

        creep.moveTo(controller)
        return A.proc.OK_STOP_CURRENT
    }

    function upgradeController(name: string) {
        const creep = Game.creeps[name]
        /** 检测到错误, 立即释放资源 */
        if ( !creep || creep.hits < creep.hitsMax ) {
            C.cancel(name)
            workerName = null
            return [A.proc.STOP_ERR, `Creep [${name}] 无法找到`] as [ typeof A.proc.STOP_ERR, string ]
        }

        /** 最后几秒, 撤离 */
        if ( creep.ticksToLive < 3 ) {
            if ( creep.pos.lookFor(LOOK_STRUCTURES).filter(s => s.structureType === STRUCTURE_CONTAINER || s.structureType === STRUCTURE_ROAD).length > 0 )
                creep.travelTo( creep.pos, { flee: true, ignoreCreeps: false, range: 1, avoidStructureTypes: [ STRUCTURE_CONTAINER ] } )
            return A.proc.OK_STOP_CURRENT
        }

        const controller = Game.rooms[roomName]?.controller
        if ( !controller?.my || (controller.level === 8 && !restoringDowngrade) ) return A.proc.OK
        if ( upgradesRemaining <= 0 || creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0 ) return A.proc.OK

        if ( creep.upgradeController(controller) === OK ) upgradesRemaining--
        if ( creep.store.getUsedCapacity(RESOURCE_ENERGY) < calcBodyEffectiveness(creep.body, WORK, 'work', UPGRADE_CONTROLLER_POWER) )
            return A.proc.OK_STOP_NEXT
        return A.proc.OK_STOP_CURRENT
    }

    const gotoSource = getEnergy(roomName, () => workerName, name => workerName = name)
    const [handler, reserveLab] = L.reserve(roomName, { resourceType: RESOURCE_CATALYZED_GHODIUM_ACID, getBodyPartsCount: () => !! Game.creeps[workerName] && Game.rooms[roomName].controller.level < 8 ? countBoostableBodyParts(Game.creeps[workerName], WORK) : 0 }, false)

    A.proc.createProc([
        [ 'check', checkUpgrade ],
        [ 'JUMP', () => !!workerName, 'gotoSource' ],
        () => C.acquire('weak_upgrader', roomName, name => workerName = name), 
        [ 'JUMP', () => Game.rooms[roomName]?.controller?.level === 8, 'gotoSource' ],
        ...reserveLab, 
        () => L.boost(handler, () => workerName, name => workerName = name), 
        [ 'gotoSource', gotoSource ],
        () => gotoController(workerName),
        () => upgradeController(workerName),
        [ 'JUMP', () => true, 'check' ]
    ], `${roomName} => Upgrade`)
}

export function registerFastUpgrade() {
    C.design('weak_upgrader', {
        body: {
            1: [ CARRY, WORK, MOVE ], 
            2: [ CARRY, WORK, MOVE, MOVE ], 
            3: [ CARRY, CARRY, WORK, WORK, MOVE, MOVE, MOVE, MOVE ], 
            4: [ CARRY, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE ], 
            5: [ CARRY, CARRY, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE ], 
            6: [ CARRY, CARRY, CARRY, CARRY, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE ], 
            // 6: [ CARRY, CARRY, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE ], 
            7: [ CARRY, CARRY, CARRY, CARRY, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE ], 
            // 7: [ CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE ], 
            // RCL 8 每次成功升级恢复固定的降级计时，1 WORK 足够。
            8: [ CARRY, WORK, MOVE, MOVE ]
        }, 
        amount: 1
    })
    C.design('dedicated_upgrader', {
        body: {
            3: [ CARRY, WORK, WORK, WORK, MOVE, MOVE ], 
            4: [ CARRY, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE ]
        }, 
        amount: 2, // At most 2 due to at most 2 sources, 
        priority: C.PRIORITY_CASUAL
    })
}

function issueFastUpgradesBuildProc(roomName: string, controllerId: Id<StructureController>, pos: RoomPosition, structureType: StructureConstant) {
    const info = () => controllerUnit.getController2Structure(controllerId)
    const isBuildRequired = !Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, pos).filter(s => s.structureType === structureType)[0]
    const buildCompleteSignal = A.proc.signal.createSignal(!isBuildRequired ? 1 : 0)
    if ( !isBuildRequired ) {
        info()[structureType].id = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, pos).filter(s => s.structureType === structureType)[0].id
        return buildCompleteSignal
    }

    const pid = issueBuildStructureProc(roomName, STRUCTURE_CONTAINER, () => info()[STRUCTURE_CONTAINER], buildCompleteSignal)

    A.proc.trigger('watch', () => {
        return Game.getObjectById(controllerId) && Game.getObjectById(controllerId).level >= 3 && Game.getObjectById(controllerId).level < 6 && !Game.getObjectById(info()[structureType].id)
    }, [pid])

    return buildCompleteSignal
}

function issueFastUpgradeProc(roomName: string, controllerId: Id<StructureController>, controllerPos: Pos, maximumNumOfUpgrader: number) {
    const info = () => controllerUnit.getController2Structure(controllerId)
    const buildContainerCompleteSignal = issueFastUpgradesBuildProc(roomName, controllerId, new RoomPosition(info()[STRUCTURE_CONTAINER].pos.x, info()[STRUCTURE_CONTAINER].pos.y, roomName), STRUCTURE_CONTAINER)

    function fillContainer() {
        if ( Game.rooms[roomName].controller.level >= 6 ) {
            // 销毁 container, 腾位置给矿物采集
            if ( info()[STRUCTURE_CONTAINER].id ) {
                if ( Game.getObjectById(info()[STRUCTURE_CONTAINER].id) ) Game.getObjectById(info()[STRUCTURE_CONTAINER].id).destroy()
                info()[STRUCTURE_CONTAINER].id = null
            }
            if ( A.proc.signal.getValue(buildContainerCompleteSignal) === 1 ) A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 1 })
            return [ A.proc.STOP_ERR, `Container 无法找到` ] as [ typeof A.proc.STOP_ERR, string ]
        }
        
        if ( !info()[STRUCTURE_CONTAINER].id || !Game.getObjectById(info()[STRUCTURE_CONTAINER].id) ) {
            info()[STRUCTURE_CONTAINER].id = null
            if ( A.proc.signal.getValue(buildContainerCompleteSignal) === 1 ) A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 1 })
            return [ A.proc.STOP_ERR, `Container 无法找到` ] as [ typeof A.proc.STOP_ERR, string ]
        }

        const container = Game.getObjectById(info()[STRUCTURE_CONTAINER].id)
        const capacity = A.res.query(container.id, A.res.CAPACITY)

        if ( capacity < CARRY_CAPACITY )
            return A.res.request({ id: container.id, resourceType: A.res.CAPACITY, amount: {lowerbound: CARRY_CAPACITY, request: 0} })

        const requestedSource = A.res.requestSource( roomName, RESOURCE_ENERGY, CARRY_CAPACITY, container.pos, true )
        if ( requestedSource.code !== A.proc.OK )
            return requestedSource.code

        const amount = A.res.query(requestedSource.id, RESOURCE_ENERGY)
        if ( amount < CARRY_CAPACITY )
            return A.res.request({ id: requestedSource.id, resourceType: RESOURCE_ENERGY, amount: { lowerbound: CARRY_CAPACITY, request: 0 } })
        
        const transferAmount = Math.min(amount, capacity)
        assertWithMsg( A.res.request({ id: container.id, resourceType: A.res.CAPACITY, amount: transferAmount }) === A.proc.OK, getFileNameAndLineNumber() )
        assertWithMsg( A.res.request({ id: requestedSource.id, resourceType: RESOURCE_ENERGY, amount: transferAmount }) === A.proc.OK, getFileNameAndLineNumber() )
        T.transfer(requestedSource.id, container.id, RESOURCE_ENERGY, transferAmount, { allowLooseGrouping: true })
        return A.proc.OK_STOP_CURRENT
    }

    const containerPid = A.proc.createProc([
        () => A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 0 }), 
        fillContainer
    ], `${roomName} Fast Upgrade's Container`, true)

    const upgraderPids = []
    const upgraderNames = []
    const upgraderStatus = []
    for ( let upgraderIdx = 0; upgraderIdx < Math.min(maximumNumOfUpgrader, getAvailableSurroundingPos(info()[STRUCTURE_CONTAINER].pos).length - 1); ++upgraderIdx ) {
        upgraderNames.push(null)
        upgraderStatus.push('withdraw')
        upgraderPids.push(A.proc.createProc([
            () => A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 0 }), 
            () => {
                if ( !info()[STRUCTURE_CONTAINER].id || !Game.getObjectById(info()[STRUCTURE_CONTAINER].id) ) {
                    info()[STRUCTURE_CONTAINER].id = null
                    if ( A.proc.signal.getValue(buildContainerCompleteSignal) === 1 ) A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 1 })
                    return [ A.proc.STOP_ERR, `Container 无法找到` ] as [ typeof A.proc.STOP_ERR, string ]
                }
                return A.res.request({ id: info()[STRUCTURE_CONTAINER].id, resourceType: RESOURCE_ENERGY, amount: {lowerbound: CARRY_CAPACITY, request: 0} })
            }, 
            () => C.acquire('dedicated_upgrader', roomName, name => upgraderNames[upgraderIdx] = name), 
            () => {
                if ( Game.rooms[roomName].controller.level >= 6 ) {
                    // 销毁 container, 腾位置给矿物采集
                    if ( info()[STRUCTURE_CONTAINER].id ) {
                        if ( Game.getObjectById(info()[STRUCTURE_CONTAINER].id) ) Game.getObjectById(info()[STRUCTURE_CONTAINER].id).destroy()
                        info()[STRUCTURE_CONTAINER].id = null
                    }
                    if ( A.proc.signal.getValue(buildContainerCompleteSignal) === 1 ) A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 1 })
                    const name = upgraderNames[upgraderIdx]
                    const creep = Game.creeps[name]
                    if ( !creep || creep.hits < creep.hitsMax ) C.cancel(name)
                    else C.release(name)
                    upgraderNames[upgraderIdx] = null
                    return A.proc.STOP_SLEEP
                }

                const name = upgraderNames[upgraderIdx]
                const creep = Game.creeps[name]
                /** 检测到错误, 立即释放资源 */
                if ( !creep || creep.hits < creep.hitsMax ) {
                    C.cancel(name)
                    upgraderNames[upgraderIdx] = null
                    return [A.proc.STOP_ERR, `Creep [${name}] 无法找到`] as [ typeof A.proc.STOP_ERR, string ]
                }

                /** 最后几秒, 撤离 */
                if ( creep.ticksToLive < 3 ) {
                    if ( creep.pos.lookFor(LOOK_STRUCTURES).filter(s => s.structureType === STRUCTURE_CONTAINER || s.structureType === STRUCTURE_ROAD).length > 0 )
                        creep.travelTo( creep.pos, { flee: true, ignoreCreeps: false, range: 1, avoidStructureTypes: [ STRUCTURE_CONTAINER ] } )
                    return A.proc.OK_STOP_CURRENT
                }

                if ( !info()[STRUCTURE_CONTAINER].id || !Game.getObjectById(info()[STRUCTURE_CONTAINER].id) ) {
                    info()[STRUCTURE_CONTAINER].id = null
                    if ( A.proc.signal.getValue(buildContainerCompleteSignal) === 1 ) A.proc.signal.Swait({ signalId: buildContainerCompleteSignal, lowerbound: 1, request: 1 })
                    return [ A.proc.STOP_ERR, `Container 无法找到` ] as [ typeof A.proc.STOP_ERR, string ]
                }

                const container = Game.getObjectById(info()[STRUCTURE_CONTAINER].id)

                if ( upgraderStatus[upgraderIdx] === 'withdraw' ) {
                    if ( creep.store.getFreeCapacity() === 0 ) upgraderStatus[upgraderIdx] = 'work'
                    else if ( creep.store.getUsedCapacity(RESOURCE_ENERGY) > 0 && A.res.query(container.id, RESOURCE_ENERGY) <= 0 ) upgraderStatus[upgraderIdx] = 'work'
                    else {
                        if ( creep.pos.getRangeTo(container) > 1 ) creep.moveTo(container)
                        else {
                            const amount = A.res.query(container.id, RESOURCE_ENERGY)
                            if ( amount <= 0 ) return A.res.request({ id: container.id, resourceType: RESOURCE_ENERGY, amount: { lowerbound: CARRY_CAPACITY, request: 0 } })
                            const withdrawAmount = Math.min(amount, creep.store.getFreeCapacity())
                            assertWithMsg( A.res.request({ id: container.id, resourceType: RESOURCE_ENERGY, amount: withdrawAmount }) === A.proc.OK, getFileNameAndLineNumber() )
                            assertWithMsg( creep.withdraw(container, RESOURCE_ENERGY, withdrawAmount) === OK, getFileNameAndLineNumber() )
                            A.timer.add(Game.time + 1, () => A.res.signal(info()[STRUCTURE_CONTAINER].id, A.res.CAPACITY, withdrawAmount), [], `${container.id} 资源更新`)
                        }
                        return A.proc.OK_STOP_CURRENT
                    }
                } else {
                    if ( creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0 ) {
                        upgraderStatus[upgraderIdx] = 'withdraw'
                        return A.proc.OK_STOP_CURRENT
                    }
                    if ( creep.upgradeController(Game.rooms[roomName].controller) === ERR_NOT_IN_RANGE ) creep.moveTo(Game.rooms[roomName].controller)
                    return A.proc.OK_STOP_CURRENT
                }
                return A.proc.OK_STOP_CURRENT
            }
        ], `${roomName} Fast Upgrade's Upgrader ${upgraderIdx}`, true))
    }

    A.proc.trigger('watch', () => {
        return Game.getObjectById(controllerId) && Game.getObjectById(controllerId).level >= 3 && Game.getObjectById(controllerId).level < 6
    }, [ containerPid, ...upgraderPids ])
}

export function issueFastUpgrade( roomName: string ): (() => Id<StructureLink>)[] {
    const room = Game.rooms[roomName]
    assertWithMsg( room && room.controller && room.controller.my, `无法为非自己控制的房间创建 Upgrade 方法` )
    const sources = Game.rooms[roomName].find(FIND_SOURCES) // 根据 Source 数量决定最快升级数量
    issueUpgradeProc(roomName)
    // if ( controllerUnit.isControllerFit(room.controller.id) ) {
    //     issueFastUpgradeProc(roomName, room.controller.id, room.controller.pos, sources.length)
    // } else {
    //     log(LOG_ERR, `无法为 ${roomName} 创建迅速升级方法`)
    // }
    return []
}
