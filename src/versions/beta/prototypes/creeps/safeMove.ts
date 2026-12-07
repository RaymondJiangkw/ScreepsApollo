import { planModule as P } from '@/modules/plan'

const ROOM_SIZE = 50
const TILE_COUNT = ROOM_SIZE * ROOM_SIZE
const RANGED_ATTACK_RANGE = 3
const WALL = 1
const PERIMETER = 2
const OUTSIDE = 3
const INSIDE = 4

type SafeArea = { roomName: string, levels: Uint8Array }
type ProtectionPlan = { perimeter: number[], ramparts: Map<number, Id<StructureRampart>>, area?: SafeArea | null }
const plans = new Map<string, ProtectionPlan>()
const checkedAreas = new Map<string, SafeArea | undefined>()
let checkedTick = -1
const constraints = new Map<string, { area: SafeArea | undefined, level: SafeMoveLevel }>()
let constraintTick = -1

function tileIndex({ x, y }: { x: number, y: number }) {
    return y * ROOM_SIZE + x
}

function flood(queue: number[], visit: (next: number, from: number) => boolean) {
    for ( let i = 0; i < queue.length; i++ ) {
        const index = queue[i]
        const x = index % ROOM_SIZE
        const y = Math.floor(index / ROOM_SIZE)
        for ( let dy = -1; dy <= 1; dy++ ) {
            for ( let dx = -1; dx <= 1; dx++ ) {
                if ( (!dx && !dy) || x + dx < 0 || x + dx >= ROOM_SIZE || y + dy < 0 || y + dy >= ROOM_SIZE ) continue
                const next = index + dx + dy * ROOM_SIZE
                if ( visit(next, index) ) queue.push(next)
            }
        }
    }
}

function calculateSafeArea(room: Room, perimeter: number[]): SafeArea | undefined {
    const terrain = room.getTerrain()
    const cells = new Uint8Array(TILE_COUNT)
    for ( let y = 0; y < ROOM_SIZE; y++ ) {
        for ( let x = 0; x < ROOM_SIZE; x++ ) {
            if ( terrain.get(x, y) === TERRAIN_MASK_WALL ) cells[tileIndex({ x, y })] = WALL
        }
    }
    for ( const index of perimeter ) cells[index] = PERIMETER

    const outside: number[] = []
    function visitOutside(index: number) {
        if ( cells[index] !== 0 ) return false
        cells[index] = OUTSIDE
        return true
    }
    for ( let i = 0; i < ROOM_SIZE; i++ ) {
        for ( const index of [i, (ROOM_SIZE - 1) * ROOM_SIZE + i, i * ROOM_SIZE, i * ROOM_SIZE + ROOM_SIZE - 1] ) {
            if ( visitOutside(index) ) outside.push(index)
        }
    }
    flood(outside, visitOutside)

    // 只纳入与围线相邻的封闭区，排除房间中无关的孤立地形。
    const levels = new Uint8Array(TILE_COUNT)
    const inside = [...perimeter]
    flood(inside, index => {
        if ( cells[index] !== 0 ) return false
        cells[index] = INSIDE
        levels[index] = 2
        return true
    })
    if ( inside.length === perimeter.length ) return

    // 距离按八方向计算，远程攻击可以越过墙和 rampart。
    const distance = new Uint8Array(TILE_COUNT)
    for ( const index of outside ) distance[index] = 1
    for ( const index of perimeter ) {
        levels[index] = 1
        distance[index] = 2
        outside.push(index)
    }
    flood(outside, (next, from) => {
        if ( distance[next] || distance[from] > RANGED_ATTACK_RANGE ) return false
        distance[next] = distance[from] + 1
        if ( levels[next] ) levels[next] = 1
        return true
    })
    return { roomName: room.name, levels }
}

function checkSafeArea(roomName: string): SafeArea | undefined {
    const room = Game.rooms[roomName]
    if ( !room?.controller?.my ) return
    const planned = P.getPlannedPerimeter(roomName)
    if ( !planned?.length ) return

    let plan = plans.get(roomName)
    if ( plan?.perimeter.length !== planned.length || !planned.every((pos, index) => tileIndex(pos) === plan.perimeter[index]) ) {
        plan = { perimeter: planned.map(tileIndex), ramparts: new Map() }
        plans.set(roomName, plan)
    }
    if ( plan.area === null ) return

    for ( const pos of planned ) {
        const index = tileIndex(pos)
        const id = plan.ramparts.get(index)
        let rampart = id && Game.getObjectById(id)
        if ( !rampart ) {
            rampart = room.lookForAt(LOOK_STRUCTURES, pos.x, pos.y)
                .find((structure): structure is StructureRampart => structure.structureType === STRUCTURE_RAMPART)
            if ( !rampart ) return
            plan.ramparts.set(index, rampart.id)
        }
        if ( !rampart.my || rampart.isPublic ) return
    }

    // 围线状态可以变化，地形和规划围线的计算结果跨 tick 复用。
    if ( plan.area === undefined ) plan.area = calculateSafeArea(room, plan.perimeter) ?? null
    return plan.area ?? undefined
}

export function getSafeArea(roomName: string): SafeArea | undefined {
    if ( checkedTick !== Game.time ) {
        checkedTick = Game.time
        checkedAreas.clear()
    }
    if ( !checkedAreas.has(roomName) ) checkedAreas.set(roomName, checkSafeArea(roomName))
    return checkedAreas.get(roomName)
}

export function isSafePosition(area: SafeArea | undefined, pos: Pos, level: SafeMoveLevel): boolean {
    return !!area && area.roomName === pos.roomName && area.levels[tileIndex(pos)] >= level
}

export function limitToSafeArea(matrix: CostMatrix, area: SafeArea, level: SafeMoveLevel) {
    for ( let index = 0; index < TILE_COUNT; index++ ) {
        if ( area.levels[index] < level ) matrix.set(index % ROOM_SIZE, Math.floor(index / ROOM_SIZE), 0xff)
    }
}

export function setSafeMove(name: string, roomName: string, level: SafeMoveLevel) {
    if ( constraintTick !== Game.time ) {
        constraints.clear()
        constraintTick = Game.time
    }
    if ( !level ) {
        constraints.delete(name)
        return
    }
    const area = getSafeArea(roomName)
    constraints.set(name, { area, level })
    return area
}

export function respectsSafeMove(name: string, pos: Pos | undefined): boolean {
    const constraint = constraintTick === Game.time ? constraints.get(name) : undefined
    return !constraint || (!!pos && isSafePosition(constraint.area, pos, constraint.level))
}
