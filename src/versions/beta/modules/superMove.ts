/**
 * 增强版 MoveTo
 * 
 * 支持 CostMatrix 缓存, Creep 位置注册, flee / avoidStructures / 保护区域内移动 etc.
 * 支持对穿, 工作位置避免, 自动位置缓存等
 */

const STATIC = 9
const ROAD_COST = 1
const PLAIN_COST = 2
const SWAMP_COST = 10
const IMPOSSIBLE_COST = 0xff

type ExtendedDirectionConstant = DirectionConstant | typeof STATIC

function posAndDirection2Pos(pos: { x: number, y: number }, direction: ExtendedDirectionConstant) {
    if ( direction === TOP ) return { x: pos.x, y: pos.y - 1 }
    else if ( direction === TOP_RIGHT ) return { x: pos.x + 1, y: pos.y - 1 }
    else if ( direction === RIGHT ) return { x: pos.x + 1, y: pos.y }
    else if ( direction === BOTTOM_RIGHT ) return { x: pos.x + 1, y: pos.y + 1 }
    else if ( direction === BOTTOM ) return { x: pos.x, y: pos.y + 1 }
    else if ( direction === BOTTOM_LEFT ) return { x: pos.x - 1, y: pos.y + 1 }
    else if ( direction === LEFT ) return { x: pos.x - 1, y: pos.y }
    else if ( direction === TOP_LEFT ) return { x: pos.x - 1, y: pos.y - 1 }
    else return { x: pos.x, y: pos.y }
}

function serializePath(path: RoomPosition[]): string {
    let ret = ""
    for ( let idx = 1; idx < path.length; ++idx ) ret += path[idx - 1].getDirectionTo(path[idx]).toString()
    return ret
}

function decipherSerializedPath(path: string): ExtendedDirectionConstant {
    if ( path.length === 0 ) return STATIC
    else return Number.parseInt(path.charAt(0)) as DirectionConstant
}

function unshiftDirection2SerializedPath(path: string, direction: ExtendedDirectionConstant): string {
    return direction.toString() + path
}

function shiftSerializedPath(path: string): string {
    return path.substring(1)
}

class SuperMove {
    #room2CostMatrix: { [roomName: string]: CostMatrix }
    #room2SafeCostMatrix: { [roomName: string]: CostMatrix }
    #room2Pos2Structures: { [roomName: string]: { [pos: string]: Id<Structure>[] } }
    #room2Structure2Pos: { [roomName: string]: { [structure in StructureConstant]?: { x: number, y: number }[] } }
    #room2creep2Pos: { [roomName: string]: { [name: string]: { x: number, y: number } } }
    #room2WorkPos: { [roomName: string]: { x: number, y: number }[] }
    #room2currentTickIntent: { [roomName: string]: { name: string, x: number, y: number }[] }

    #getRoomStatus(roomName: string) {
        if ( !(roomName in this.#room2CostMatrix) ) {
            const defaultCostMatrix = new PathFinder.CostMatrix()
            const terrain = new Room.Terrain(roomName)
            for ( let xx = 0; xx < 50; ++xx ) for ( let yy = 0; yy < 50; ++yy ) {
                const type = terrain.get(xx, yy)
                if ( type === 0 ) defaultCostMatrix.set(xx, yy, ROAD_COST)
                else if ( type === 1 ) defaultCostMatrix.set(xx, yy, IMPOSSIBLE_COST)
                else defaultCostMatrix.set(xx, yy, SWAMP_COST)
            }

            this.#room2CostMatrix[roomName] = defaultCostMatrix.clone()
            this.#room2SafeCostMatrix[roomName] = defaultCostMatrix.clone()
            this.#room2Pos2Structures[roomName] = {}
            this.#room2Structure2Pos[roomName] = {}
            this.#room2creep2Pos[roomName] = {}
            this.#room2WorkPos[roomName] = []
            this.#room2currentTickIntent[roomName] = []
        }
    }

    constructor() {
        this.#room2CostMatrix = {}
        this.#room2SafeCostMatrix = {}
        this.#room2Pos2Structures = {}
        this.#room2Structure2Pos = {}
        this.#room2creep2Pos = {}
        this.#room2WorkPos = {}
        this.#room2currentTickIntent = {}
    }
}