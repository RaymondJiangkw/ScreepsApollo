/**
 * 核心转移模块
 */

import { Apollo as A } from "@/framework/apollo"
import { creepModule as C } from "@/modules/creep"
import { planModule as P } from "@/modules/plan"
import { getTransferUnit, transferModule as T } from "@/modules/transfer"
import { assertWithMsg, convertPosToString, getFileNameAndLineNumber, insertSortedBy, log, LOG_DEBUG, LOG_ERR } from "@/utils"
import { getStorageMaintainAmount, getStorageMaintainFromTerminalList, getStorageMaxMaintainAmount, getStorageMinMaintainAmount } from "../config.production"
import { registerWorkPosition } from '../prototypes/creeps/workPositions'

const unitName = 'centralTransfer'
const tagName = 'transferStructures'

export function getCentralTransferUnit(controllerLevel: number) {
    if ( controllerLevel >= 8 ) return 2000
    if ( controllerLevel === 6 ) return 1000
    if ( controllerLevel === 5 ) return 500
    if ( controllerLevel === 4 ) return 200
    return 0
}

export function registerCentralTransfer() {
    C.design(`centralTransferer`, {
        body: {
            4: [ CARRY, CARRY, CARRY, CARRY, MOVE ], 
            5: [ CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE ], 
            6: [ CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE ], 
            8: [ CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE ]
        }, 
        priority: C.PRIORITY_IMPORTANT, 
        amount: 1
    })
}

/** 用于判定 Extension 是否属于本模块填充 */
export function isBelongingToCentralTransferFilling(pos: RoomPosition) {
    const planInfo = P.plan(pos.roomName, 'unit', unitName, true)
    /** 如果无法完成规划, 则一定不属于 */
    if ( planInfo === null )
        return false
    const leftTopPos = planInfo.leftTops[0]
    if ( !!Game.rooms[pos.roomName].storage ) {
        // 只有当 Storage 存在时, 才判定是否属于
        return pos.x >= leftTopPos.x + 1 && pos.y >= leftTopPos.y + 1 && pos.x <= leftTopPos.x + 3 && pos.y <= leftTopPos.y + 3
    } else return false
}

function triggerStorageEnergyStore(storage: StructureStorage) {
    return A.res.query(storage.id, RESOURCE_ENERGY) < getStorageMinMaintainAmount(RESOURCE_ENERGY) && A.res.query(storage.id, A.res.CAPACITY) > getStorageMaintainAmount("free before store")
}

function isStorageEnergyReceivable(storage: StructureStorage) {
    return A.res.query(storage.id, RESOURCE_ENERGY) < getStorageMaxMaintainAmount(RESOURCE_ENERGY) && A.res.query(storage.id, A.res.CAPACITY) > getStorageMaintainAmount("free before store")
}

function triggerStorageMineralStore(storage: StructureStorage, mineralType: MineralConstant) {
    return A.res.query(storage.id, mineralType) < getStorageMinMaintainAmount("mineral") && A.res.query(storage.id, A.res.CAPACITY) > getStorageMaintainAmount("free before store")
}

function isStorageMineralReceivable(storage: StructureStorage, mineralType: MineralConstant) {
    return A.res.query(storage.id, mineralType) < getStorageMaxMaintainAmount("mineral") && A.res.query(storage.id, A.res.CAPACITY) > getStorageMaintainAmount("free before store")
}

function issueCentralTransferProc(roomName: string, leftTopPos: Pos ) {
    const posStorage = new RoomPosition(leftTopPos.x + 1, leftTopPos.y + 1, leftTopPos.roomName)
    const posNuker = new RoomPosition(leftTopPos.x + 2, leftTopPos.y + 1, leftTopPos.roomName)
    const posPowerSpawn = new RoomPosition(leftTopPos.x + 3, leftTopPos.y + 1, leftTopPos.roomName)
    const posTerminal = new RoomPosition(leftTopPos.x + 1, leftTopPos.y + 2, leftTopPos.roomName)
    const posWork = new RoomPosition(leftTopPos.x + 2, leftTopPos.y + 2, leftTopPos.roomName)
    registerWorkPosition(posWork, 'centralTransferer')
    const posExtension = new RoomPosition(leftTopPos.x + 3, leftTopPos.y + 2, leftTopPos.roomName)
    const posLink = new RoomPosition(leftTopPos.x + 1, leftTopPos.y + 3, leftTopPos.roomName)
    const posFactory = new RoomPosition(leftTopPos.x + 2, leftTopPos.y + 3, leftTopPos.roomName)

    const takeOverQueue = T.createTakeOver()

    let idStorage: Id<StructureStorage> = null
    let idNuker: Id<StructureNuker> = null
    let idPowerSpawn: Id<StructurePowerSpawn> = null
    let idTerminal: Id<StructureTerminal> = null
    let idExtension: Id<StructureExtension> = null
    let idLink: Id<StructureLink> = null
    let idFactory: Id<StructureFactory> = null

    const hasLinkSignalId = A.proc.signal.createSignal(0)

    function checkStructures() {
        // 注销既有
        if ( !idStorage || !Game.getObjectById(idStorage) ) {
            if ( idStorage !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idStorage)
                A.res.removeSource(roomName, 'all', idStorage)
            }
            idStorage = null
        }
        if ( !idNuker || !Game.getObjectById(idNuker) ) {
            if ( idNuker !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idNuker)
            }
            idNuker = null
        }
        if ( !idPowerSpawn || !Game.getObjectById(idPowerSpawn) ) {
            if ( idPowerSpawn !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idPowerSpawn)
            }
            idPowerSpawn = null
        }
        if ( !idTerminal || !Game.getObjectById(idTerminal) ) {
            if ( idTerminal !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idTerminal)
            }
            idTerminal = null
        }
        if ( !idExtension || !Game.getObjectById(idExtension) ) {
            if ( idExtension !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idExtension)
            }
            idExtension = null
        }
        if ( !idLink || !Game.getObjectById(idLink) ) {
            if ( idLink !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idLink)
                if ( A.proc.signal.getValue(hasLinkSignalId) === 1 ) assertWithMsg( A.proc.signal.Swait({ signalId: hasLinkSignalId, lowerbound: 1, request: 1 }) === A.proc.OK, getFileNameAndLineNumber() )
            }
            idLink = null
        }
        if ( !idFactory || !Game.getObjectById(idFactory) ) {
            if ( idFactory !== null ) {
                T.removeTakeOver(takeOverQueue.queueId, "all", idFactory)
            }
            idFactory = null
        }
        // 注册现有
        const structureStorage = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posStorage).filter(s => s.structureType === STRUCTURE_STORAGE)[0] as StructureStorage
        const structureNuker = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posNuker).filter(s => s.structureType === STRUCTURE_NUKER)[0] as StructureNuker
        const structurePowerSpawn = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posPowerSpawn).filter(s => s.structureType === STRUCTURE_POWER_SPAWN)[0] as StructurePowerSpawn
        const structureTerminal = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posTerminal).filter(s => s.structureType === STRUCTURE_TERMINAL)[0] as StructureTerminal
        const structureExtension = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posExtension).filter(s => s.structureType === STRUCTURE_EXTENSION)[0] as StructureExtension
        const structureLink = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posLink).filter(s => s.structureType === STRUCTURE_LINK)[0] as StructureLink
        const structureFactory = Game.rooms[roomName].lookForAt(LOOK_STRUCTURES, posFactory).filter(s => s.structureType === STRUCTURE_FACTORY)[0] as StructureFactory
        if ( !idStorage && !!structureStorage ) {
            idStorage = structureStorage.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idStorage)
            A.res.registerSource(roomName, "all", idStorage)
        }
        if ( !idNuker && !!structureNuker ) {
            idNuker = structureNuker.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idNuker)
        }
        if ( !idPowerSpawn && !!structurePowerSpawn ) {
            idPowerSpawn = structurePowerSpawn.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idPowerSpawn)
        }
        if ( !idTerminal && !!structureTerminal ) {
            idTerminal = structureTerminal.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idTerminal)
        }
        if ( !idExtension && !!structureExtension ) {
            idExtension = structureExtension.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idExtension)
        }
        if ( !idLink && !!structureLink ) {
            idLink = structureLink.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idLink)
            if ( A.proc.signal.getValue( hasLinkSignalId ) <= 0 )
                assertWithMsg( A.proc.signal.Ssignal({ signalId: hasLinkSignalId, request: 1 }) === A.proc.OK, getFileNameAndLineNumber() )
        }
        if ( !idFactory && !!structureFactory ) {
            idFactory = structureFactory.id
            T.bindTakeOver(takeOverQueue.queueId, "all", idFactory)
        }
        return A.proc.STOP_SLEEP
    }

    const pid = A.proc.createProc([
        () => P.exist(roomName, unitName, tagName), 
        () => checkStructures()
    ], `${roomName} => CentralTransfer 建筑注册注销`)

    let structureAmount: number = 0
    A.proc.trigger('watch', () => {
        const amount = P.existNum(roomName, unitName, tagName)
        if ( structureAmount === amount ) return false
        else {
            structureAmount = amount
            return true
        }
    }, [ pid ])

    let workerName = null
    let currentTransferTask: typeof takeOverQueue.queue[number] = null
    let targetDict: { [resourceType in ResourceConstant]?: number } = {}

    A.proc.createProc([
        () => P.exist(roomName, unitName, tagName, 2), 
        [ "start", () => A.proc.signal.Swait({ signalId: takeOverQueue.lengthSignalId, lowerbound: 1, request: 1 }) ], 
        () => {
            currentTransferTask = takeOverQueue.queue.shift()
            assertWithMsg( !currentTransferTask.afterSignalId, `CentralTransfer 区域传输任务不支持 afterSignal` )
            return A.proc.OK
        }, 
        () => C.acquire('centralTransferer', roomName, name => workerName = name, posWork), 
        () => {
            const creep = Game.creeps[workerName]
            if ( !creep || creep.hits < creep.hitsMax ) {
                C.cancel(workerName)
                workerName = null
                // 恢复任务
                assertWithMsg( Object.keys(targetDict).length === 0, `centralTransfer 传输任务应当无丢失!` )
                if ( !currentTransferTask.finishWithdraw ) {
                    insertSortedBy(takeOverQueue.queue, currentTransferTask, 'priority')
                    A.proc.signal.Ssignal({ signalId: takeOverQueue.lengthSignalId, request: 1 })
                } else {
                    if ( currentTransferTask.callback ) A.timer.add(Game.time + 1, currentTransferTask.callback, [], `centralTransfer transfer 任务完成后执行回调函数`)
                }

                targetDict = {}
                currentTransferTask = null
                return [A.proc.STOP_ERR, `Creep [${workerName}] 无法找到`] as [ typeof A.proc.STOP_ERR, string ]
            }
            if ( creep.pos.roomName !== posWork.roomName || creep.pos.x !== posWork.x || creep.pos.y !== posWork.y ) {
                creep.moveTo( posWork )
                return A.proc.OK_STOP_CURRENT
            }
            if ( creep.store.getUsedCapacity() === 0 ) return A.proc.OK
            for ( const resourceType in creep.store ) {
                const amount = creep.store.getUsedCapacity(resourceType as ResourceConstant)
                if ( !!Game.rooms[roomName].storage && A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) >= amount ) {
                    assertWithMsg( A.res.request({ id: Game.rooms[roomName].storage.id, resourceType: A.res.CAPACITY, amount: amount }) === A.proc.OK, getFileNameAndLineNumber() )
                    assertWithMsg( creep.transfer(Game.rooms[roomName].storage, resourceType as ResourceConstant, amount) === OK, getFileNameAndLineNumber() )
                    A.timer.add(Game.time + 1, (id, resourceType, amount) => A.res.signal(id, resourceType, amount), [ Game.rooms[roomName].storage.id, resourceType, amount ], `更新 ${roomName}'s Storage`)
                } else creep.drop(resourceType as ResourceConstant)
                return A.proc.OK_STOP_CURRENT
            }
        }, 
        [ 'withdraw', () => {
            const creep = Game.creeps[workerName]
            /** 检测到错误, 立即释放资源 */
            if ( !creep || creep.ticksToLive < 3 || creep.hits < creep.hitsMax ) {
                if ( creep ) creep.suicide()
                // 释放 Creep
                C.cancel(workerName)
                workerName = null
                // 恢复任务
                assertWithMsg( Object.keys(targetDict).length === 0, `centralTransfer 传输任务应当无丢失!` )
                if ( !currentTransferTask.finishWithdraw ) {
                    insertSortedBy(takeOverQueue.queue, currentTransferTask, 'priority')
                    A.proc.signal.Ssignal({ signalId: takeOverQueue.lengthSignalId, request: 1 })
                } else {
                    if ( currentTransferTask.callback ) A.timer.add(Game.time + 1, currentTransferTask.callback, [], `centralTransfer transfer 任务完成后执行回调函数`)
                }
                
                targetDict = {}
                currentTransferTask = null
                return [A.proc.STOP_ERR, `Creep [${workerName}] 无法找到`] as [ typeof A.proc.STOP_ERR, string ]
            }

            assertWithMsg( creep.store.getFreeCapacity() > 0, getFileNameAndLineNumber() )
            assertWithMsg( !!currentTransferTask.fromId, getFileNameAndLineNumber() )

            const source = Game.getObjectById(currentTransferTask.fromId)
            if ( !source ) {
                const to = Game.getObjectById(currentTransferTask.toId)
                if ( !!to ) {
                    for ( const { resourceType, amount } of currentTransferTask.content )
                        assertWithMsg( A.res.signal(currentTransferTask.toId, A.res.describeCapacity(to, resourceType), amount) === A.proc.OK, getFileNameAndLineNumber() )
                    if ( Object.keys(targetDict).length > 0 )
                        return [ A.proc.OK_STOP_CUSTOM, 'moveToTarget' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
                }
                targetDict = {}
                currentTransferTask = null
                return [ A.proc.OK_STOP_CUSTOM, 'start' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
            }

            /** 确定运输的种类和数量 & 确定是否运输完成 */
            let resourceType = currentTransferTask.content[0].resourceType
            let capacity = creep.store.getFreeCapacity()
            let amount = Math.min(capacity, currentTransferTask.content[0].amount)
            assertWithMsg( amount >= 0 && amount <= (source.store[resourceType] || 0), `取资源时, ${source} 应至少有 ${amount} ${resourceType} 但只有 ${source.store[resourceType] || 0}.` )
            assertWithMsg( creep.withdraw(source, resourceType, amount) === OK, getFileNameAndLineNumber() )
            A.timer.add(Game.time + 1, (sourceId, capacityType, amount) => A.res.signal(sourceId, capacityType, amount), [source.id, A.res.describeCapacity(source, resourceType), amount], `取资源后, 更新源建筑的容量`)

            currentTransferTask.content[0].amount -= amount
            targetDict[resourceType] = (targetDict[resourceType] || 0) + amount
            if ( currentTransferTask.content[0].amount === 0 ) {
                currentTransferTask.content.shift()
                currentTransferTask.finishWithdraw = currentTransferTask.content.length === 0
            }

            if ( currentTransferTask.finishWithdraw || capacity === amount || creep.ticksToLive === 3 || creep.ticksToLive <= Object.keys(targetDict).length + 1 ) return A.proc.OK_STOP_NEXT
            else return A.proc.OK_STOP_CURRENT
        } ], 
        ['transfer', () => {
            const creep = Game.creeps[workerName]
            /** 检测到错误, 立即释放资源 */
            if ( !creep || creep.hits < creep.hitsMax ) {
                // 释放 Creep
                C.cancel(workerName)
                workerName = null
                // 恢复任务 (可能被 kill)
                // assertWithMsg( Object.keys(targetDict).length === 0, `centralTransfer 传输任务应当无丢失!` )
                if ( !currentTransferTask.finishWithdraw ) {
                    insertSortedBy(takeOverQueue.queue, currentTransferTask, 'priority')
                    A.proc.signal.Ssignal({ signalId: takeOverQueue.lengthSignalId, request: 1 })
                } else {
                    if ( currentTransferTask.callback ) A.timer.add(Game.time + 1, currentTransferTask.callback, [], `centralTransfer transfer 任务完成后执行回调函数`)
                }
                
                targetDict = {}
                currentTransferTask = null
                return [A.proc.STOP_ERR, `Creep [${workerName}] 无法找到`] as [ typeof A.proc.STOP_ERR, string ]
            }

            const target = Game.getObjectById(currentTransferTask.toId)
            if ( !target ) {
                const source = Game.getObjectById(currentTransferTask.fromId)
                if ( !!source ) {
                    for ( const { resourceType, amount } of currentTransferTask.content )
                        assertWithMsg( A.res.signal(currentTransferTask.fromId, resourceType, amount) === A.proc.OK, getFileNameAndLineNumber() )
                }
                targetDict = {}
                currentTransferTask = null
                return [ A.proc.OK_STOP_CUSTOM, 'start' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
            }

            const resourceType = Object.keys(targetDict)[0] as ResourceConstant
            const amount = targetDict[resourceType]
            assertWithMsg( amount <= creep.store[resourceType] && amount <= target.store.getFreeCapacity(resourceType), `centralTransfer -> 242 ${amount}` )
            assertWithMsg( creep.transfer(target, resourceType, amount) === OK, getFileNameAndLineNumber() )
            A.timer.add(Game.time + 1, (targetId, resourceType, amount) => A.res.signal(targetId, resourceType, amount), [target.id, resourceType, amount], `转移资源后, 更新目标建筑相应资源的数量`)
            delete targetDict[resourceType]

            if ( Object.keys(targetDict).length > 0 ) return A.proc.OK_STOP_CURRENT
            
            // 本趟卸完后归还搬运工，下一 tick 从队首选单并取货。
            C.release(workerName)
            workerName = null
            if ( currentTransferTask.finishWithdraw ) {
                if ( currentTransferTask.callback ) A.timer.add(Game.time + 1, currentTransferTask.callback, [], `centralTransfer transfer 任务完成后执行回调函数`)
            } else {
                insertSortedBy(takeOverQueue.queue, currentTransferTask, 'priority')
                A.proc.signal.Ssignal({ signalId: takeOverQueue.lengthSignalId, request: 1 })
            }
            currentTransferTask = null
            return [ A.proc.OK_STOP_CUSTOM, 'start' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
        }]
    ], `${roomName} => CentralTransfer`)

    /** 返回 Link 相关函数 */
    const receivableAmount = () => idLink && idStorage && Game.getObjectById(idLink) && Game.getObjectById(idStorage) && isStorageEnergyReceivable(Game.getObjectById(idStorage)) ? Math.min(A.res.query(idLink, A.res.CAPACITY_ENERGY), A.res.query(idStorage, A.res.CAPACITY)) : 0
    const sendableAmount = () => idLink && Game.getObjectById(idLink) ? Math.min(A.res.query(idLink, A.res.CAPACITY_ENERGY), idStorage && Game.getObjectById(idStorage) ? A.res.query(idStorage, RESOURCE_ENERGY) : 0) : 0
    return {
        'getId': () => idLink, 
        existSignalId: hasLinkSignalId, 
        receivableAmount: receivableAmount, 
        sendableAmount: sendableAmount, 
        /**
         * transferEnergy 保证成功后立即调用
         * @param amount 需要是 decay 后获得的实际数量
         */
        receive: (amount: number, callback: () => void) => {
            assertWithMsg( amount <= receivableAmount(), getFileNameAndLineNumber() )
            assertWithMsg( A.res.request( { id: idLink, resourceType: A.res.CAPACITY_ENERGY, amount } ) === A.proc.OK, getFileNameAndLineNumber() )
            assertWithMsg( A.res.request( { id: idStorage, resourceType: A.res.CAPACITY, amount } ) === A.proc.OK, getFileNameAndLineNumber() )
            A.timer.add(Game.time + 1, () => {
                // idLink energy 一进一出, 不用再重复申请
                T.transfer( idLink, idStorage, RESOURCE_ENERGY, amount, { callback } )
            }, [], `将资源从 Link 转移到 Storage`)
        }, 
        send: (amount: number, target: Id<StructureLink>, sendCallback: (sent: boolean) => void) => {
            const effectiveAmount = amount - Math.ceil(amount * LINK_LOSS_RATIO)
            assertWithMsg( effectiveAmount > 0, getFileNameAndLineNumber() )
            const srcLink = Game.getObjectById(idLink)
            assertWithMsg( !!srcLink && srcLink.cooldown <= 0, getFileNameAndLineNumber() )
            const tarLink = Game.getObjectById(target)
            assertWithMsg( !!tarLink, getFileNameAndLineNumber() )
            const storage = Game.getObjectById(idStorage)
            assertWithMsg( !!storage, getFileNameAndLineNumber() )

            assertWithMsg( A.res.query(storage.id, RESOURCE_ENERGY) >= amount, getFileNameAndLineNumber() )
            assertWithMsg( A.res.query(srcLink.id, A.res.CAPACITY_ENERGY) >= amount, getFileNameAndLineNumber() )
            assertWithMsg( A.res.query(tarLink.id, A.res.CAPACITY_ENERGY) >= effectiveAmount, getFileNameAndLineNumber() )

            A.res.request({ id: idStorage, resourceType: RESOURCE_ENERGY, amount })
            A.res.request({ id: idLink, resourceType: A.res.CAPACITY_ENERGY, amount })
            A.res.request({ id: target, resourceType: A.res.CAPACITY_ENERGY, amount: effectiveAmount })

            T.transfer(idStorage, idLink, RESOURCE_ENERGY, amount, { callback: () => {
                const from = Game.getObjectById(srcLink.id)
                const to = Game.getObjectById(target)
                if ( !from || !to || A.res.query(from.id, RESOURCE_ENERGY) < amount || from.transferEnergy(to, amount) !== OK ) {
                    if ( to ) A.res.signal(to.id, A.res.CAPACITY_ENERGY, effectiveAmount)
                    log(LOG_ERR, `Link 转发失败: ${srcLink.id} => ${target} (${amount})`)
                    sendCallback(false)
                    return
                }
                A.res.request({ id: from.id, resourceType: RESOURCE_ENERGY, amount })
                A.timer.add(Game.time + 1, () => {
                    if ( Game.getObjectById(from.id) ) A.res.signal(from.id, A.res.CAPACITY_ENERGY, amount)
                    if ( Game.getObjectById(target) ) A.res.signal(target, RESOURCE_ENERGY, effectiveAmount)
                    sendCallback(true)
                }, [], `将资源从 ${from.id} 转移到 ${target}`)
            } })
        }
    }
}

function issueEnergyStoreProc(roomName: string, leftTopPos: Pos) {
    const posStorage = new RoomPosition(leftTopPos.x + 1, leftTopPos.y + 1, leftTopPos.roomName)
    let oneTimeTransferSignal = A.proc.signal.createSignal(1)
    const pid = A.proc.createProc([
        ['wait', () => A.proc.signal.Swait({ signalId: oneTimeTransferSignal, lowerbound: 1, request: 0 })], 
        () => {
            const TRANSFER_UNIT = getTransferUnit(Game.rooms[roomName].controller.level)
            // 只从 Container 里拿
            const requestedSource = A.res.requestSource(roomName, RESOURCE_ENERGY, TRANSFER_UNIT, posStorage, false, id => Game.getObjectById(id).structureType === STRUCTURE_CONTAINER)

            if ( !Game.rooms[roomName] || !Game.rooms[roomName].storage || A.res.query(Game.rooms[roomName].storage.id, RESOURCE_ENERGY) >= getStorageMaxMaintainAmount(RESOURCE_ENERGY) || A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) <= getStorageMaintainAmount("free before store") || !requestedSource.id ) return A.proc.STOP_SLEEP

            const amount = A.res.query(requestedSource.id, RESOURCE_ENERGY)
            if ( amount < TRANSFER_UNIT )
                return A.res.request({ id: requestedSource.id, resourceType: RESOURCE_ENERGY, amount: {lowerbound: TRANSFER_UNIT, request: 0} })

            const capacity = Math.min(getStorageMaxMaintainAmount(RESOURCE_ENERGY) - A.res.query(Game.rooms[roomName].storage.id, RESOURCE_ENERGY), A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) - getStorageMaintainAmount("free before store"), amount)
            if ( capacity <= 0 ) return A.proc.STOP_SLEEP

            assertWithMsg( A.proc.signal.Swait({ signalId: oneTimeTransferSignal, lowerbound: 1, request: 1 }) === A.proc.OK, getFileNameAndLineNumber() )
            assertWithMsg( A.res.request({ id: requestedSource.id, resourceType: RESOURCE_ENERGY, amount: capacity }) === A.proc.OK, getFileNameAndLineNumber() )
            assertWithMsg( A.res.request({ id: Game.rooms[roomName].storage.id, resourceType: A.res.CAPACITY, amount: capacity }) === A.proc.OK, getFileNameAndLineNumber() )
            T.transfer(requestedSource.id, Game.rooms[roomName].storage.id, RESOURCE_ENERGY, capacity, { allowLooseGrouping: true, callback: () => A.proc.signal.Ssignal({ signalId: oneTimeTransferSignal, request: 1 }) })

            return [ A.proc.OK_STOP_CUSTOM, "wait" ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
        }
    ], `${roomName} => Energy Store`, true)
    A.proc.trigger("watch", () => {
        return !!Game.rooms[roomName] && !!Game.rooms[roomName].storage && triggerStorageEnergyStore(Game.rooms[roomName].storage) && !!A.res.requestSource(roomName, RESOURCE_ENERGY, null, null, false, id => Game.getObjectById(id).structureType === STRUCTURE_CONTAINER).id
    }, [ pid ])
}

function issueMineralStoreProc(roomName: string, leftTopPos: Pos, mineralType: MineralConstant) {
    const posStorage = new RoomPosition(leftTopPos.x + 1, leftTopPos.y + 1, leftTopPos.roomName)
    let oneTimeTransferSignal = A.proc.signal.createSignal(1)
    const pid = A.proc.createProc([
        ['wait', () => A.proc.signal.Swait({ signalId: oneTimeTransferSignal, lowerbound: 1, request: 0 })], 
        () => {
            const TRANSFER_UNIT = getTransferUnit(Game.rooms[roomName].controller.level)
            // 只从 Container 里拿
            const requestedSource = A.res.requestSource(roomName, mineralType, TRANSFER_UNIT, posStorage, false, id => Game.getObjectById(id).structureType === STRUCTURE_CONTAINER)

            if ( !Game.rooms[roomName] || !Game.rooms[roomName].storage || A.res.query(Game.rooms[roomName].storage.id, mineralType) >= getStorageMaxMaintainAmount("mineral") || A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) <= getStorageMaintainAmount("free before store") || !requestedSource.id ) return A.proc.STOP_SLEEP

            const amount = A.res.query(requestedSource.id, mineralType)
            if ( amount < TRANSFER_UNIT )
                return A.res.request({ id: requestedSource.id, resourceType: mineralType, amount: {lowerbound: TRANSFER_UNIT, request: 0} })

            const capacity = Math.min(getStorageMaxMaintainAmount("mineral") - A.res.query(Game.rooms[roomName].storage.id, mineralType), A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) - getStorageMaintainAmount("free before store"), amount)
            if ( capacity <= 0 ) return A.proc.STOP_SLEEP

            assertWithMsg( A.proc.signal.Swait({ signalId: oneTimeTransferSignal, lowerbound: 1, request: 1 }) === A.proc.OK, getFileNameAndLineNumber() )
            assertWithMsg( A.res.request({ id: requestedSource.id, resourceType: mineralType, amount: capacity }) === A.proc.OK, getFileNameAndLineNumber() )
            assertWithMsg( A.res.request({ id: Game.rooms[roomName].storage.id, resourceType: A.res.CAPACITY, amount: capacity }) === A.proc.OK, getFileNameAndLineNumber() )
            T.transfer(requestedSource.id, Game.rooms[roomName].storage.id, mineralType, capacity, { allowLooseGrouping: true, callback: () => A.proc.signal.Ssignal({ signalId: oneTimeTransferSignal, request: 1 })})

            return [ A.proc.OK_STOP_CUSTOM, "wait" ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
        }
    ], `${roomName} => Mineral Store`, true)
    A.proc.trigger("watch", () => {
        return !!Game.rooms[roomName] && !!Game.rooms[roomName].storage && triggerStorageMineralStore(Game.rooms[roomName].storage, mineralType) && !!A.res.requestSource(roomName, mineralType, null, null, false, id => Game.getObjectById(id).structureType === STRUCTURE_CONTAINER).id
    }, [ pid ])
}

function issueTerminalStoreProc(roomName: string) {
    if ( !Game.rooms[roomName] ) return
    const mineralType = Game.rooms[roomName].find(FIND_MINERALS)[0].mineralType
    let oneTimeTransferSignal = A.proc.signal.createSignal(1)
    const pid = A.proc.createProc([
        () => P.exist(roomName, 'centralTransfer', 'storage'),
        () => P.exist(roomName, 'centralTransfer', 'terminal'), 
        ['wait', () => A.proc.signal.Swait({ signalId: oneTimeTransferSignal, lowerbound: 1, request: 0 })], 
        () => {
            const terminal = Game.rooms[roomName].terminal
            const storage = Game.rooms[roomName].storage
            if ( !terminal || !storage ) return [ A.proc.STOP_ERR, `无法在 ${roomName} 找到 Storage 或 Terminal` ] as [ typeof A.proc.STOP_ERR, string ]

            if ( A.res.query(storage.id, A.res.CAPACITY) <= getStorageMaintainAmount("free before store") ) return A.proc.STOP_SLEEP

            let isFinish = true
            for ( const resourceType of getStorageMaintainFromTerminalList() ) {
                if ( resourceType === mineralType ) continue
                if ( A.res.query(storage.id, resourceType) >= getStorageMaxMaintainAmount(resourceType) ) continue

                isFinish = false

                const amount = A.res.query(terminal.id, resourceType)
                if ( amount <= 0 ) continue

                const capacity = Math.min(getStorageMaxMaintainAmount(resourceType) - A.res.query(storage.id, resourceType), A.res.query(storage.id, A.res.CAPACITY) - getStorageMaintainAmount("free before store"), amount)

                if ( capacity <= 0 ) continue

                assertWithMsg( A.proc.signal.Swait({signalId: oneTimeTransferSignal, lowerbound: 1, request: 1}) === A.proc.OK, getFileNameAndLineNumber() )
                assertWithMsg( A.res.request({ id: terminal.id, resourceType: resourceType, amount: capacity }) === A.proc.OK, getFileNameAndLineNumber() )
                assertWithMsg( A.res.request({ id: storage.id, resourceType: A.res.CAPACITY, amount: capacity }) === A.proc.OK, getFileNameAndLineNumber() )

                T.transfer(terminal.id, storage.id, resourceType, capacity, { allowLooseGrouping: true, callback: () => A.proc.signal.Ssignal({ signalId: oneTimeTransferSignal, request: 1 }) })

                return [ A.proc.OK_STOP_CUSTOM, "wait" ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
            }

            if ( isFinish ) return A.proc.STOP_SLEEP
            return A.proc.OK_STOP_CURRENT
        }
    ], `${roomName} => Store From Terminal`, true)
    A.proc.trigger("watch", () => {
        if ( !Game.rooms[roomName] || !Game.rooms[roomName].storage || !Game.rooms[roomName].terminal || A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) <= getStorageMaintainAmount("free before store") ) return false
        let anyResourceNeedFill = false
        for ( const resourceType of getStorageMaintainFromTerminalList() ) {
            if ( resourceType === mineralType ) continue
            anyResourceNeedFill = anyResourceNeedFill || A.res.query(Game.rooms[roomName].storage.id, resourceType) < getStorageMinMaintainAmount(resourceType)
            if ( anyResourceNeedFill ) break
        }
        return anyResourceNeedFill
    }, [ pid ])
}

export function issueCentralTransfer(roomName: string) {
    const mineralType = Game.rooms[roomName].find(FIND_MINERALS)[0].mineralType
    const planInfo = P.plan(roomName, 'unit', unitName, true)
    assertWithMsg( planInfo !== null, `运行核心转移模块的房间, 一定需要是可规划完成的` )
    const leftTopPos = planInfo.leftTops[0]
    issueEnergyStoreProc(roomName, leftTopPos)
    issueMineralStoreProc(roomName, leftTopPos, mineralType)
    issueTerminalStoreProc(roomName)
    return issueCentralTransferProc(roomName, leftTopPos)
}
