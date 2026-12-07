import { creepModule as C } from '@/modules/creep'
import { convertPosToString } from '@/utils'
import { Traveler } from './traveler'
import { isSafePosition, limitToSafeArea, respectsSafeMove, setSafeMove } from './safeMove'
import { applyWorkPositionCosts, canEnterWorkPosition, hasWorkPositions } from './workPositions'

type MoveTarget = RoomPosition | { pos: RoomPosition }
type Swap = { first: string, second: string, firstTo: RoomPosition, secondTo: RoomPosition }

const moves = new Map<string, RoomPosition | undefined>()
const swaps = new Map<string, Swap>()
let moveTick = -1
let nativeMove: Creep['move']

function currentMoves() {
    if ( moveTick !== Game.time ) {
        moves.clear()
        moveTick = Game.time
    }
    return moves
}

function forgetPath(creep: Creep) {
    const memory = creep.memory as CreepMemory & { _move?: unknown, _trav?: TravelData }
    delete memory._move
    if ( memory._trav ) delete memory._trav.path
}

function stepAside(creep: Creep, claimed: Set<string>) {
    for ( let direction = TOP; direction <= TOP_LEFT; direction++ ) {
        const pos = Traveler.positionAtDirection(creep.pos, direction)
        if ( !pos || Traveler.isExit(pos) || claimed.has(convertPosToString(pos)) ) continue
        if ( !respectsSafeMove(creep.name, pos) || !canEnterWorkPosition(creep, pos) ) continue
        const blocked = pos.look().some(entry => {
            if ( entry.type === LOOK_TERRAIN ) return entry.terrain === 'wall'
            if ( entry.type === LOOK_STRUCTURES ) {
                const structure = entry.structure
                if ( structure instanceof StructureRampart ) return !structure.my && !structure.isPublic
                return structure.structureType === STRUCTURE_PORTAL || (OBSTACLE_OBJECT_TYPES as readonly string[]).includes(structure.structureType)
            }
            if ( entry.type === LOOK_CONSTRUCTION_SITES ) {
                return entry.constructionSite.my && (OBSTACLE_OBJECT_TYPES as readonly string[]).includes(entry.constructionSite.structureType)
            }
            return (OBSTACLE_OBJECT_TYPES as readonly string[]).includes(entry.type)
        })
        if ( blocked ) continue
        if ( nativeMove.call(creep, direction as DirectionConstant) !== OK ) return false
        claimed.add(convertPosToString(pos))
        forgetPath(creep)
        return true
    }
    return false
}

export function resolveCreepSwaps() {
    const intentions = currentMoves()
    for ( const [key, { first, second, firstTo, secondTo }] of swaps ) {
        if ( !Game.creeps[first]?.pos.isEqualTo(firstTo) || !Game.creeps[second]?.pos.isEqualTo(secondTo) ) swaps.delete(key)
    }

    const handled = new Set<string>()
    let claimed: Set<string>

    for ( const [name, destination] of intentions ) {
        const creep = Game.creeps[name]
        if ( !creep || !destination || handled.has(name) ) continue
        const blocker = destination.lookFor(LOOK_CREEPS).find(other => other.my && !other.spawning)
        if ( !blocker || handled.has(blocker.name) ) continue

        const reciprocal = intentions.get(blocker.name)?.isEqualTo(creep.pos)
        if ( !reciprocal && (intentions.has(blocker.name) || !C.isIdle(blocker)) ) continue

        const key = creep.id < blocker.id ? `${creep.id}:${blocker.id}` : `${blocker.id}:${creep.id}`
        if ( swaps.has(key) ) {
            // 两只 creep 还在上次换位的格子上，优先尝试侧让，避免换回去。
            if ( !reciprocal && !claimed ) {
                claimed = new Set()
                for ( const pos of intentions.values() ) if ( pos ) claimed.add(convertPosToString(pos))
            }
            if ( reciprocal || !stepAside(blocker, claimed) ) {
                creep.cancelOrder('move')
                forgetPath(creep)
                if ( reciprocal ) {
                    blocker.cancelOrder('move')
                    forgetPath(blocker)
                }
            }
        } else {
            if ( !reciprocal ) {
                if ( !respectsSafeMove(blocker.name, creep.pos) || !canEnterWorkPosition(blocker, creep.pos) ) continue
                if ( nativeMove.call(blocker, blocker.pos.getDirectionTo(creep.pos)) !== OK ) continue
                forgetPath(blocker)
            }
            swaps.set(key, { first: name, second: blocker.name, firstTo: blocker.pos, secondTo: creep.pos })
        }
        handled.add(name)
        handled.add(blocker.name)
    }
}

export function mountCreepSwaps() {
    nativeMove = Creep.prototype.move
    Creep.prototype.move = function(this: Creep, direction: DirectionConstant | Creep) {
        const result = nativeMove.call(this, direction)
        if ( result === OK ) {
            const pos = typeof direction === 'number' ? Traveler.positionAtDirection(this.pos, direction) : undefined
            const destination = typeof direction === 'number' ? pos || undefined : direction.pos
            if ( !respectsSafeMove(this.name, destination) || (destination && !canEnterWorkPosition(this, destination)) ) {
                this.cancelOrder('move')
                forgetPath(this)
                return ERR_INVALID_ARGS
            }
            currentMoves().set(this.name, pos || undefined)
        }
        return result
    }

    const cancelOrder = Creep.prototype.cancelOrder
    Creep.prototype.cancelOrder = function(this: Creep, methodName: string) {
        const result = cancelOrder.call(this, methodName)
        if ( result === OK && methodName === 'move' ) currentMoves().delete(this.name)
        return result
    }

    const moveTo = Creep.prototype.moveTo
    Creep.prototype.moveTo = function(this: Creep, target: number | MoveTarget, second?: number | MoveToOpts, options?: MoveToOpts) {
        const opts = typeof target === 'number' ? options : second as MoveToOpts | undefined
        const safeMove = opts?.safeMove ?? 0
        const area = setSafeMove(this.name, this.pos.roomName, safeMove)
        if ( safeMove ) {
            const targetRoom = typeof target === 'number' ? this.pos.roomName : Traveler.normalizePos(target)?.roomName
            if ( !isSafePosition(area, this.pos, safeMove) || targetRoom !== this.pos.roomName ) return ERR_NO_PATH
        }

        const pathOptions = safeMove || hasWorkPositions() ? {
            ...opts,
            ...(safeMove ? { maxRooms: 1, reusePath: 0 } : {}),
            costCallback: (roomName: string, matrix: CostMatrix) => {
                const costs = applyWorkPositionCosts(roomName, opts?.costCallback?.(roomName, matrix) || matrix, this)
                if ( !safeMove ) return costs
                const restricted = costs.clone()
                limitToSafeArea(restricted, area, safeMove)
                return restricted
            }
        } : opts
        const tryMove = (withOptions?: MoveToOpts) => typeof target === 'number'
            ? moveTo.call(this, target, second, withOptions)
            : moveTo.call(this, target, withOptions)
        const result = tryMove(pathOptions)
        if ( safeMove && result === ERR_INVALID_ARGS ) return ERR_NO_PATH
        if ( result !== ERR_NO_PATH || opts?.ignoreCreeps !== undefined || opts?.noPathFinding ) return result
        const retry = tryMove({ ...pathOptions, ignoreCreeps: true, reusePath: 0 })
        return safeMove && retry === ERR_INVALID_ARGS ? ERR_NO_PATH : retry
    }
}
