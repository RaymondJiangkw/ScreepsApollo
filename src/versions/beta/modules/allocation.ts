import { Apollo as A } from '@/framework/apollo'
import { allocation } from '../config.allocation'
import { getTerminalMaintainAmount } from '../config.production'
import { marketModule as M } from './market'

type Colony = { terminal: StructureTerminal, mineral: MineralConstant }

class AllocationModule {
    #rooms = new Map<string, MineralConstant>()
    #issued = false

    register(room: Room) {
        this.#rooms.set(room.name, room.find(FIND_MINERALS)[0]?.mineralType)
    }

    #terminal(roomName: string) {
        const room = Game.rooms[roomName]
        const terminal = room?.terminal
        return room?.controller?.my && terminal?.my && terminal.isActive() ? terminal : undefined
    }

    issue() {
        if ( this.#issued ) return
        A.proc.createProc([() => {
            const sleep: [typeof A.proc.STOP_SLEEP, number] = [A.proc.STOP_SLEEP, allocation.interval]
            const colonies: Colony[] = []
            for ( const [roomName, mineral] of this.#rooms ) {
                const terminal = this.#terminal(roomName)
                if ( terminal ) colonies.push({ terminal, mineral })
            }
            if ( colonies.length < 2 || colonies.every(({ terminal }) => terminal.cooldown > 0) ) return sleep

            const { energy, mineral } = allocation
            this.#balance(colonies, colonies, RESOURCE_ENERGY, energy.receiveBelow, energy.receiveTarget)
            for ( const resource of new Set(colonies.map(colony => colony.mineral)) ) {
                if ( !resource ) continue
                const sources = colonies.filter(colony => colony.mineral === resource)
                const receivers = colonies.filter(colony => colony.mineral !== resource)
                this.#balance(receivers, sources, resource, mineral.receiveBelow, mineral.receiveTarget)
            }
            return sleep
        }], '跨房间资源调配', false, null)
        this.#issued = true
    }

    #balance(receivers: Colony[], sources: Colony[], resource: ResourceConstant, below: number, target: number) {
        const energy = resource === RESOURCE_ENERGY
        const needs = receivers.map(({ terminal }) => ({
            terminal, stock: A.res.query(terminal.id, resource) + M.pendingTerminalFill(terminal.room.name, resource)
        }))
            .filter(({ stock }) => stock < below)
            .sort((a, b) => a.stock - b.stock)
        for ( const { terminal, stock } of needs ) {
            const to = terminal.room.name
            const capacity = Math.floor(Math.min(target - stock, A.res.query(terminal.id, A.res.CAPACITY) - getTerminalMaintainAmount('free before store')))
            if ( capacity < TERMINAL_MIN_SEND ) continue

            const nearest = sources.filter(source => source.terminal.id !== terminal.id)
                .map(({ terminal }) => ({ terminal, distance: Game.map.getRoomLinearDistance(terminal.room.name, to, true) }))
                .sort((a, b) => a.distance - b.distance || a.terminal.room.name.localeCompare(b.terminal.room.name))

            for ( const { terminal: source } of nearest ) {
                if ( source.cooldown > 0 ) continue
                const budget = A.res.query(source.id, RESOURCE_ENERGY) - allocation.energy.sendAbove
                const from = source.room.name
                let low = 0
                let high = Math.floor(Math.min(capacity, A.res.query(source.id, resource), energy ? budget : capacity))
                while ( low < high ) {
                    const amount = Math.ceil((low + high) / 2)
                    const cost = Game.market.calcTransactionCost(amount, from, to) + (energy ? amount : 0)
                    if ( cost <= budget ) low = amount
                    else high = amount - 1
                }
                if ( low >= TERMINAL_MIN_SEND && M.send(from, to, resource, low) === OK ) break
            }
        }
    }
}

export const allocationModule = new AllocationModule()
