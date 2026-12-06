import { Apollo as A } from '@/framework/apollo'
import { creepModule as C } from '@/modules/creep'
import { marketModule as M } from './market'

declare global {
    interface Memory {
        /** false 关闭，数组只显示指定房间，默认显示自有房间 */
        roomHud?: boolean | string[]
    }
}

const SAMPLE_INTERVAL = 5
const ROW_LIMIT = 8
const ROW_HEIGHT = 0.88

const colors = {
    background: '#0c1420',
    surface: '#131f2e',
    line: '#34465b',
    text: '#e9f0f7',
    muted: '#a1b2c6',
    green: '#78e4c2',
    blue: '#9bc2ff',
    amber: '#f3c773',
    red: '#ff9b9b'
}

type ProcessInfo = ReturnType<typeof A.proc.inspectRooms>[number]
type RoomStatus = ReturnType<typeof sampleRoom>
type PanelText = (value: string, x: number, y: number, color?: string, align?: 'left' | 'right', font?: number | string) => void

let sampledAt = -Infinity
let snapshots = new Map<string, RoomStatus>()

function sampleRoom(room: Room, processes: ProcessInfo[]) {
    const pool = C.inspectRoom(room.name)
    const terminal = room.terminal
    return {
        name: room.name,
        level: room.controller.level,
        processes: processes.sort((a, b) => processRank(a) - processRank(b) || (b.cpu ?? 0) - (a.cpu ?? 0) || a.pid - b.pid)
            .map(proc => ({
                ...proc,
                role: proc.waitingForCreep ? `?${proc.waitingForCreep.type}` :
                    [...new Set(proc.creeps.map(name => Game.creeps[name]?.memory.spawnType).filter(Boolean))].join('+')
            })),
        pool: pool.sort((a, b) => b.waiting - a.waiting || b.busy - a.busy || a.type.localeCompare(b.type)),
        terminal: terminal ? {
            used: terminal.store.getUsedCapacity(),
            capacity: terminal.store.getCapacity(),
            energy: terminal.store.getUsedCapacity(RESOURCE_ENERGY),
            cooldown: terminal.cooldown,
            active: terminal.isActive()
        } : undefined,
        market: terminal ? M.inspectRoom(room.name) : undefined
    }
}

function processRank(proc: ProcessInfo) {
    if ( proc.failed ) return 0
    if ( proc.state === 'Ready' || proc.state === 'Running' ) return 1
    if ( proc.waitingForCreep ) return 2
    return proc.state === 'Stuck' ? 3 : 4
}

function clip(value: string, width: number) {
    let result = ''
    for ( const char of value ) {
        width -= char.charCodeAt(0) > 127 ? 2 : 1
        if ( width < 0 ) return result + '…'
        result += char
    }
    return result
}

function compact(number: number) {
    if ( number >= 1_000_000 ) return `${(number / 1_000_000).toFixed(1)}m`
    if ( number >= 1_000 ) return `${(number / 1_000).toFixed(1)}k`
    return String(number)
}

function orderSummary(orders: Record<string, number>) {
    const items = Object.entries(orders).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1])
    return items.slice(0, 2).map(([resource, amount]) => `${clip(resource, 9)} ${compact(amount)}`).join(' · ') +
        (items.length > 2 ? ` +${items.length - 2}` : '')
}

function drawProcesses(text: PanelText, status: RoomStatus) {
    const rows = status.processes
    const ready = rows.filter(proc => !proc.failed && (proc.state === 'Ready' || proc.state === 'Running')).length
    const waiting = rows.filter(proc => proc.state === 'Stuck').length
    const sleeping = rows.filter(proc => proc.state === 'Sleep').length
    const failed = rows.filter(proc => proc.failed).length
    text('PROCESSES', 1.9, 4.0, colors.green, 'left', 'bold 0.50 sans-serif')
    text(`${ready} ready · ${waiting} wait · ${sleeping} idle${failed ? ` · ${failed} retry` : ''}`, 1.9, 4.9, failed ? colors.red : colors.muted)
    text('CREEP', 18.4, 5.8, colors.muted, 'right')
    text('CPU', 21.1, 5.8, colors.muted, 'right')
    rows.slice(0, ROW_LIMIT).forEach((proc, i) => {
        const y = 6.75 + i * ROW_HEIGHT
        const marker = proc.failed ? 'ERR' : proc.state === 'Stuck' ? 'WAIT' :
            proc.state === 'Sleep' ? 'IDLE' : proc.lastRun === sampledAt ? 'OK' : 'RDY'
        const color = proc.failed ? colors.red : proc.state === 'Stuck' ? colors.amber :
            proc.state === 'Sleep' ? colors.muted : colors.green
        const label = proc.description.replace(status.name, '').replace(/^[\s=>]+/, '').trim()
        text(marker, 1.9, y, color, 'left', 0.36)
        text(clip(label, 22), 4.0, y)
        text(clip(proc.role, 15), 18.4, y, colors.blue, 'right', 0.38)
        text(proc.cpu == null ? '—' : proc.cpu.toFixed(2), 21.1, y, colors.muted, 'right')
    })
    if ( !rows.length ) text('No room processes', 1.9, 6.75, colors.muted)
    if ( rows.length > ROW_LIMIT ) text(`+${rows.length - ROW_LIMIT} more`, 1.9, 14.15, colors.muted)
}

function drawCreeps(text: PanelText, status: RoomStatus) {
    const pool = status.pool
    const totals = pool.reduce((total, row) => ({ busy: total.busy + row.busy, ready: total.ready + row.ready }), { busy: 0, ready: 0 })
    text('CREEP POOLS', 22.9, 4.0, colors.blue, 'left', 'bold 0.50 sans-serif')
    text(`${totals.busy} working · ${totals.ready} idle`, 22.9, 4.9, colors.muted)
    const columns = [29.9, 31.4, 33.0, 34.3]
    const labels = ['BUSY', 'IDLE', 'PEND', 'WAIT']
    labels.forEach((label, i) => text(label, columns[i], 5.8, colors.muted, 'right', 0.33))
    pool.slice(0, ROW_LIMIT).forEach((row, i) => {
        const y = 6.75 + i * ROW_HEIGHT
        text(clip(row.type, 20), 22.9, y)
        const counts = [row.busy, row.ready, row.pending, row.waiting]
        counts.forEach((value, j) =>
            text(String(value), columns[j], y, value ? (j === 3 ? colors.amber : colors.text) : colors.muted, 'right'))
    })
    if ( !pool.length ) text('No creep requests', 22.9, 6.75, colors.muted)
    if ( pool.length > ROW_LIMIT ) text(`+${pool.length - ROW_LIMIT} more`, 22.9, 14.15, colors.muted)
}

function drawMarket(visual: RoomVisual, text: PanelText, status: RoomStatus) {
    text('TERMINAL / MARKET', 36.0, 4.0, colors.amber, 'left', 'bold 0.50 sans-serif')
    const { terminal, market } = status
    if ( !terminal || !market ) {
        text('No Terminal', 36.0, 5.35, colors.muted)
        return
    }
    const state = !terminal.active ? 'INACTIVE' : terminal.cooldown ? `CD ${terminal.cooldown}t` : 'READY'
    text(state, 48.1, 5.35, terminal.active && !terminal.cooldown ? colors.green : colors.amber, 'right')
    text(`Energy ${compact(terminal.energy)}`, 36.0, 5.35)
    const fill = Math.min(1, terminal.used / terminal.capacity)
    visual.rect(36.0, 5.85, 12.1, 0.22, { fill: colors.line, opacity: 0.9 })
    if ( fill > 0 ) visual.rect(36.0, 5.85, 12.1 * fill, 0.22, { fill: fill > 0.9 ? colors.amber : colors.blue, opacity: 0.9 })
    text(`${compact(terminal.used)} / ${compact(terminal.capacity)} used`, 36.0, 6.7, colors.muted)

    text(`Buy queue  ${orderSummary(market.buy) || '—'}`, 36.0, 7.85, colors.green)
    text(`Sell queue  ${orderSummary(market.sell) || '—'}`, 36.0, 8.75, colors.amber)
    text(`Open orders  ${market.buyOrders} buy · ${market.sellOrders} sell`, 36.0, 9.65, colors.muted)
    if ( market.incoming )
        text(`${market.incoming.order ? 'BUY' : 'IN'}   ${clip(market.incoming.resourceType, 10)} ${compact(market.incoming.amount)} · ${market.incoming.from}`, 36.0, 11.1)
    if ( market.outgoing )
        text(`${market.outgoing.order ? 'SELL' : 'OUT'}  ${clip(market.outgoing.resourceType, 10)} ${compact(market.outgoing.amount)} · ${market.outgoing.to}`, 36.0, 12.0)
}

function draw(visual: RoomVisual, status: RoomStatus) {
    const text: PanelText = (value, x, y, color = colors.text, align = 'left', font = 0.43) => {
        if ( value ) visual.text(value, x, y, { color, align, font })
    }
    visual.rect(1, 1, 47.7, 13.8, { fill: colors.background, stroke: colors.line, strokeWidth: 0.07, opacity: 0.92 })
    visual.rect(1, 1, 47.7, 2.0, { fill: colors.surface, opacity: 0.94 })
    visual.rect(1, 1, 47.7, 0.12, { fill: colors.green, opacity: 0.9 })
    visual.line(1, 3, 48.7, 3, { color: colors.line, opacity: 0.9, width: 0.05 })
    for ( const x of [22.1, 35.2] ) visual.line(x, 3.45, x, 14.1, { color: colors.line, opacity: 0.72, width: 0.05 })
    text(`${status.name}  /  RCL ${status.level}`, 1.9, 2.35, colors.text, 'left', 'bold 0.76 sans-serif')
    text(`APOLLO   ·   TICK ${sampledAt}`, 48.1, 2.32, colors.muted, 'right', 0.49)
    drawProcesses(text, status)
    drawCreeps(text, status)
    drawMarket(visual, text, status)
}

export function drawRoomHud() {
    const setting = Memory.roomHud
    if ( setting === false ) return
    const rooms = Object.values(Game.rooms).filter(room => room.controller?.my &&
        (!Array.isArray(setting) || setting.includes(room.name)))
    if ( !rooms.length ) return
    if ( Game.time - sampledAt >= SAMPLE_INTERVAL || rooms.some(room => !snapshots.has(room.name)) ) {
        const byRoom = _.groupBy(A.proc.inspectRooms(), proc => proc.roomName)
        snapshots = new Map(rooms.map(room => [room.name, sampleRoom(room, byRoom[room.name] ?? [])]))
        sampledAt = Game.time
    }
    for ( const room of rooms ) draw(room.visual, snapshots.get(room.name))
}
