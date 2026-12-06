/**
 * Link 管理模块
 */

import { Apollo as A } from "@/framework/apollo"
import { creepModule as C } from "@/modules/creep"
import { assertWithMsg, getFileNameAndLineNumber } from "@/utils"

interface TransitLinkInfo {
    getId: () => Id<StructureLink>
    existSignalId: string
    receivableAmount: () => number
    sendableAmount: () => number
    receive: (amount: number, callback: () => void) => void
    send: (amount: number, target: Id<StructureLink>, callback: (sent: boolean) => void) => void
}

import { getTransferUnit, transferModule as T } from "@/modules/transfer"

const MIN_SEND_AMOUNT = 700
const MIN_RECV_AMOUNT = 100

export function registerLinkManage() {
    C.design('cleaner', {
        amount: 1, 
        body: {
            1: [ CARRY, MOVE ]
        }
    })
}

export function issueLinkManage( roomName: string, senderLinkIdGetters: (() => Id<StructureLink>)[], receiverLinkIdGetters: (() => Id<StructureLink>)[], transitLinkInfo: TransitLinkInfo ) {
    let transitLinkStatus = 'idle'
    let cleanerName = null
    A.proc.createProc([
        ['start', () => A.proc.signal.Swait({ signalId: transitLinkInfo.existSignalId, lowerbound: 1, request: 0 })],
        () => {
            // 清理残留 energy
            const transitLink = Game.getObjectById(transitLinkInfo.getId())
            if ( !transitLink ) return [ A.proc.STOP_ERR, `TransitLink 无法找到!` ] as [ typeof A.proc.STOP_ERR, string ]
            if ( transitLink.store.getUsedCapacity(RESOURCE_ENERGY) === 0 ) return [ A.proc.OK_STOP_CUSTOM, 'work' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
            if ( !!Game.rooms[roomName].storage && A.res.query(Game.rooms[roomName].storage.id, A.res.CAPACITY) >= transitLink.store.getUsedCapacity(RESOURCE_ENERGY) ) {
                const amount = transitLink.store.getUsedCapacity(RESOURCE_ENERGY)
                assertWithMsg( A.res.request({ id: transitLink.id, resourceType: RESOURCE_ENERGY, amount }) === A.proc.OK, getFileNameAndLineNumber() )
                assertWithMsg( A.res.request({ id: Game.rooms[roomName].storage.id, resourceType: A.res.CAPACITY, amount }) === A.proc.OK, getFileNameAndLineNumber() )
                T.transfer(transitLink.id, Game.rooms[roomName].storage.id, RESOURCE_ENERGY, amount)
                return [ A.proc.OK_STOP_CUSTOM, 'isClean' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
            }
            return A.proc.OK
        }, 
        () => C.acquire('cleaner', roomName, name => cleanerName = name), 
        () => {
            const creep = Game.creeps[cleanerName]
            if ( !creep || creep.hits < creep.hitsMax ) {
                C.cancel(cleanerName)
                cleanerName = null
                return [ A.proc.STOP_ERR, `Creep ${cleanerName} 无法找到` ] as [ typeof A.proc.STOP_ERR, string ]
            }
            const transitLink = Game.getObjectById(transitLinkInfo.getId())
            if ( !transitLink ) return [ A.proc.STOP_ERR, `TransitLink 无法找到!` ] as [ typeof A.proc.STOP_ERR, string ]
            if ( creep.pos.getRangeTo(transitLink) > 1 ) {
                creep.travelTo(transitLink, { range: 1, avoidStructureTypes: [ STRUCTURE_CONTAINER ], ignoreCreeps: false })
                return A.proc.OK_STOP_CURRENT
            }

            if ( creep.store.getUsedCapacity() > 0 ) {
                creep.drop(RESOURCE_ENERGY)
                return A.proc.OK_STOP_CURRENT
            }

            if ( transitLink.store.getUsedCapacity(RESOURCE_ENERGY) > 0 ) {
                const amount = Math.min(transitLink.store.getUsedCapacity(RESOURCE_ENERGY), creep.store.getFreeCapacity())
                assertWithMsg( A.res.request({id: transitLink.id, resourceType: RESOURCE_ENERGY, amount}) === A.proc.OK, `linkManage -> L63` )
                assertWithMsg( creep.withdraw(transitLink, RESOURCE_ENERGY, amount) === OK, `linkManage -> L64` )
                A.timer.add(Game.time + 1, id => A.res.signal(id, A.res.CAPACITY_ENERGY, amount), [transitLink.id], `${transitLink} 资源更新`)
                return A.proc.OK_STOP_CURRENT
            }

            // 此时完成清理
            C.release(cleanerName)
            cleanerName = null
            return A.proc.OK
        }, 
        ['isClean', () => {
            const transitLink = Game.getObjectById(transitLinkInfo.getId())
            if ( !transitLink ) return [ A.proc.STOP_ERR, `TransitLink 无法找到!` ] as [ typeof A.proc.STOP_ERR, string ]
            return A.res.request({ id: transitLink.id, resourceType: A.res.CAPACITY_ENERGY, amount: { lowerbound: LINK_CAPACITY, request: 0 } })
        }],
        ['work', () => {
            if ( transitLinkStatus === 'recover' ) {
                transitLinkStatus = 'idle'
                return [ A.proc.OK_STOP_CUSTOM, 'start' ] as [ typeof A.proc.OK_STOP_CUSTOM, string ]
            }
            const transitLink = Game.getObjectById(transitLinkInfo.getId())
            if ( !transitLink ) return [ A.proc.STOP_ERR, `TransitLink 无法找到!` ] as [ typeof A.proc.STOP_ERR, string ]
            // console.log(transitLink, transitLinkStatus)
            // 检查状态
            if ( transitLinkStatus !== 'idle' ) return A.proc.OK_STOP_CURRENT

            /** 优先发送 */
            const sendableAmount = transitLinkInfo.sendableAmount()
            // console.log(sendableAmount, transitLink.cooldown)
            if ( sendableAmount >= MIN_SEND_AMOUNT && transitLink.cooldown <= 0 ) {
                for ( const receiverLinkIdGetter of receiverLinkIdGetters ) {
                    const receiverLink = Game.getObjectById(receiverLinkIdGetter())
                    if ( !receiverLink || receiverLink.cooldown > 0 || A.res.query(receiverLink.id, A.res.CAPACITY_ENERGY) <= MIN_RECV_AMOUNT ) continue
                    const receivableAmount = A.res.query(receiverLink.id, A.res.CAPACITY_ENERGY)
                    // transferEnergy 时, 根据发送量判定接收方是否有足够容量
                    const sendAmount = Math.min(receivableAmount, sendableAmount)
                    transitLinkStatus = 'busy'
                    transitLinkInfo.send(sendAmount, receiverLink.id, sent => transitLinkStatus = sent ? 'idle' : 'recover')
                    return A.proc.OK_STOP_CURRENT
                }
            }

            /** 其次接收 */
            const receivableAmount = transitLinkInfo.receivableAmount()
            // console.log(receivableAmount)
            if ( receivableAmount > MIN_RECV_AMOUNT ) {
                for ( const senderLinkIdGetter of senderLinkIdGetters ) {
                    const senderLink = Game.getObjectById(senderLinkIdGetter())
                    // 当且仅当快满的时候发送
                    if ( !senderLink || senderLink.cooldown > 0 || senderLink.store.getUsedCapacity(RESOURCE_ENERGY) < MIN_SEND_AMOUNT ) continue
                    const sendAmount = Math.min(receivableAmount, senderLink.store.getUsedCapacity(RESOURCE_ENERGY))
                    const receiveAmount = sendAmount - Math.ceil(LINK_LOSS_RATIO * sendAmount)
                    assertWithMsg( senderLink.transferEnergy(Game.getObjectById(transitLinkInfo.getId()), sendAmount) === OK, getFileNameAndLineNumber() )
                    transitLinkStatus = 'busy'
                    transitLinkInfo.receive(receiveAmount, () => transitLinkStatus = 'idle')
                    return A.proc.OK_STOP_CURRENT
                }
            }

            return A.proc.OK_STOP_CURRENT
        }]
    ], `${roomName} => Link 管理`)
}