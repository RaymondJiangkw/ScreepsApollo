const workPositions = new Map<string, Map<number, string>>()

export function hasWorkPositions() {
    return workPositions.size > 0
}

export function registerWorkPosition(pos: Pos, spawnType: string) {
    let positions = workPositions.get(pos.roomName)
    if ( !positions ) workPositions.set(pos.roomName, positions = new Map())
    positions.set(pos.y * 50 + pos.x, spawnType)
}

function ownsWorkPosition(creep: Creep | undefined, roomName: string, spawnType: string) {
    return creep?.memory?.spawnRoomName === roomName && creep.memory.spawnType === spawnType
}

export function canEnterWorkPosition(creep: Creep, pos: Pos): boolean {
    const spawnType = workPositions.get(pos.roomName)?.get(pos.y * 50 + pos.x)
    return !spawnType || ownsWorkPosition(creep, pos.roomName, spawnType)
}

export function getWorkPositionSpawnDirections(pos: RoomPosition, spawnType: string, spawnRoomName: string): DirectionConstant[] | undefined {
    const positions = workPositions.get(pos.roomName)
    if ( !positions ) return

    const blocked = new Set<DirectionConstant>()
    for ( const [index, ownerType] of positions ) {
        if ( spawnType === ownerType && spawnRoomName === pos.roomName ) continue
        const x = index % 50
        const y = Math.floor(index / 50)
        if ( (x !== pos.x || y !== pos.y) && pos.isNearTo(x, y) ) blocked.add(pos.getDirectionTo(x, y))
    }
    if ( !blocked.size ) return
    return [TOP, TOP_RIGHT, RIGHT, BOTTOM_RIGHT, BOTTOM, BOTTOM_LEFT, LEFT, TOP_LEFT].filter(direction => !blocked.has(direction))
}

export function applyWorkPositionCosts(roomName: string, matrix: CostMatrix | undefined, creep?: Creep): CostMatrix | undefined {
    const positions = workPositions.get(roomName)
    if ( !positions ) return matrix

    const costs = matrix?.clone() ?? new PathFinder.CostMatrix()
    for ( const [index, spawnType] of positions ) {
        if ( !ownsWorkPosition(creep, roomName, spawnType) ) costs.set(index % 50, Math.floor(index / 50), 0xff)
    }
    return costs
}
