const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const lodash = require('lodash')
const C = require('@screeps/common/lib/constants')

const sourceRoot = path.resolve(__dirname, '../../src')
const scripts = new Map()
const nukerCapacity = { [C.RESOURCE_ENERGY]: C.NUKER_ENERGY_CAPACITY, [C.RESOURCE_GHODIUM]: C.NUKER_GHODIUM_CAPACITY }

function scriptFor(file) {
    if (!scripts.has(file)) {
        const source = fs.readFileSync(file, 'utf8')
        const { outputText } = ts.transpileModule(source, {
            fileName: file,
            compilerOptions: { target: ts.ScriptTarget.ES2017, module: ts.ModuleKind.CommonJS }
        })
        scripts.set(file, new vm.Script(`(function (require, exports) {\n${outputText}\n})`, { filename: file }))
    }
    return scripts.get(file)
}

class Store {
    #capacity

    constructor(contents, capacity) {
        this.#capacity = capacity
        Object.assign(this, contents)
    }

    getUsedCapacity(resource) {
        if (resource) return this[resource] ?? 0
        return Object.values(this).reduce((total, amount) => total + amount, 0)
    }

    getFreeCapacity() {
        return this.#capacity - this.getUsedCapacity()
    }

    change(resource, amount) {
        this[resource] = this.getUsedCapacity(resource) + amount
        assert(this[resource] >= 0)
        assert(this.getFreeCapacity(resource) >= 0)
    }
}

class NukerStore extends Store {
    getFreeCapacity(resource) {
        if (!(resource in nukerCapacity)) return null
        return nukerCapacity[resource] - this.getUsedCapacity(resource)
    }
}

function createWorld({ creepModule = {} } = {}) {
    const objects = new Map()
    const queues = new Map()
    const roomQueueIds = new Map()
    const nukers = new Map()
    const plannedPerimeters = new Map()
    const attempts = []
    const shipments = []
    const marketQueries = []
    const logs = []
    const Memory = { logLevel: 1, creeps: {}, rooms: {} }
    const Game = {
        time: 100,
        cpu: { getUsed: () => 0 },
        rooms: {},
        creeps: {},
        getObjectById: id => objects.get(id) ?? null,
        map: {
            getRoomLinearDistance(from, to) {
                const x = name => Number(name.match(/\d+/)[0])
                return Math.abs(x(from) - x(to))
            }
        },
        market: {
            credits: 100000,
            orders: {},
            incomingTransactions: [],
            outgoingTransactions: [],
            getHistory: () => [],
            getAllOrders(query) {
                marketQueries.push(query)
                return []
            },
            calcTransactionCost(amount, from, to) {
                const distance = Game.map.getRoomLinearDistance(from, to)
                return Math.ceil(amount * (1 - Math.exp(-distance / 30)))
            }
        }
    }

    class StructureTerminal {
        my = true
        active = true
        cooldownUntil = 0
        result = C.OK
        effects = []

        constructor(room, contents, capacity) {
            this.id = `${room.name}:terminal`
            this.room = room
            this.pos = { x: 11, y: 12, roomName: room.name }
            this.store = new Store(contents, capacity)
        }

        get cooldown() {
            return Math.max(0, this.cooldownUntil - Game.time)
        }

        isActive() {
            return this.active
        }

        send(resource, amount, destination, description) {
            const intent = { from: this.room.name, to: destination, resource, amount, description, time: Game.time }
            attempts.push(intent)
            if (this.result !== C.OK) return this.result
            shipments.push(intent)
            return C.OK
        }
    }

    class RoomPosition {
        constructor(x, y, roomName) {
            Object.assign(this, { x, y, roomName })
        }
    }

    class StructureNuker {
        my = true
        structureType = C.STRUCTURE_NUKER
        launchPending = false

        constructor(room, contents) {
            this.id = `${room.name}:nuker`
            this.pos = new RoomPosition(12, 11, room.name)
            this.pos.lookFor = type => {
                assert.equal(type, C.LOOK_STRUCTURES)
                return objects.has(this.id) ? [this] : []
            }
            this.store = new NukerStore(contents)
            this.builtSignal = Apollo.proc.signal.createSignal(0)
        }

        finishConstruction() {
            objects.set(this.id, this)
            Apollo.res.register(this)
            const queueId = roomQueueIds.get(this.pos.roomName)
            if (queueId) transferModule.bindTakeOver(queueId, 'to', this.id)
            Apollo.proc.signal.Ssignal({ signalId: this.builtSignal, request: 1 })
        }

        launchNuke() {
            if (Object.keys(nukerCapacity).some(resource => this.store.getFreeCapacity(resource) > 0)) {
                return C.ERR_NOT_ENOUGH_RESOURCES
            }
            this.launchPending = true
            return C.OK
        }

        resolveLaunch() {
            if (!this.launchPending) return
            this.launchPending = false
            for (const resource of Object.keys(nukerCapacity)) this.store.change(resource, -nukerCapacity[resource])
        }
    }

    const sandbox = {
        ...C, Game, Memory, RoomPosition, StructureTerminal, StructureNuker, _: lodash,
        console: { log: (...args) => logs.push(args.join(' ')) }
    }
    for (const name of ['StructureExtension', 'StructureLink', 'StructureSpawn', 'StructureTower',
        'StructureLab', 'StructurePowerSpawn']) {
        sandbox[name] = class {}
    }
    sandbox.global = sandbox
    const context = vm.createContext(sandbox)
    const modules = new Map()

    function load(name, from = sourceRoot) {
        const relative = name.startsWith('@/') ? name.slice(2) : name
        const dir = name.startsWith('.') ? from : sourceRoot
        const file = path.resolve(dir, `${relative}.ts`)
        if (!modules.has(file)) {
            const exports = {}
            modules.set(file, exports)
            scriptFor(file).runInContext(context)(dependency => load(dependency, path.dirname(file)), exports)
        }
        return modules.get(file)
    }

    const stub = (name, exports) => modules.set(path.join(sourceRoot, `${name}.ts`), exports)
    stub('modules/errorMapper', { sourceMappedStackTrace: error => error.stack })
    const { Apollo } = load('framework/apollo')
    stub('modules/creep', {
        creepModule: { design() {}, acquire: () => Apollo.proc.STOP_SLEEP, ...creepModule }
    })
    stub('modules/plan', {
        planModule: {
            getPlannedPerimeter: roomName => plannedPerimeters.get(roomName) ?? null,
            exist(roomName, unitName, tag) {
                const nuker = nukers.get(roomName)
                if (unitName !== 'centralTransfer' || tag !== 'nuker' || !nuker) return C.OK
                return Apollo.proc.signal.Swait({ signalId: nuker.builtSignal, lowerbound: 1, request: 0 })
            },
            existNum: () => 1,
            isExisted: roomName => Game.rooms[roomName]?.layoutReady ?? false,
            plan: roomName => ({
                leftTops: [new RoomPosition(10, 10, roomName)],
                structures: { [C.STRUCTURE_NUKER]: [{ pos: nukers.get(roomName)?.pos }] }
            })
        }
    })
    load('versions/beta/config.production').registerProduction()
    const { allocation } = load('versions/beta/config.allocation')
    const { transferModule } = load('modules/transfer')
    const { marketModule } = load('versions/beta/modules/market')
    const { allocationModule } = load('versions/beta/modules/allocation')
    const { issueCentralTransfer } = load('versions/beta/modules/centralTransfer')
    const { registerNukerFill, issueNukerFill } = load('versions/beta/modules/nukerFill')
    registerNukerFill()

    function addRoom(name, options = {}) {
        const { mineral = C.RESOURCE_HYDROGEN, terminal = {}, storage = {}, capacity = C.TERMINAL_CAPACITY, fixtureQueue = true } = options
        const room = {
            name, controller: { my: true, level: 6 }, layoutReady: true,
            find(type) {
                assert.equal(type, C.FIND_MINERALS)
                return [{ mineralType: mineral }]
            },
            // Bind the real transport queue in the fixture. Creeps are completed explicitly by the test.
            lookForAt: () => []
        }
        room.storage = {
            id: `${name}:storage`, my: true, pos: { x: 11, y: 11, roomName: name },
            store: new Store(storage, C.STORAGE_CAPACITY)
        }
        room.terminal = new StructureTerminal(room, terminal, capacity)
        Game.rooms[name] = room
        const queue = fixtureQueue ? transferModule.createTakeOver() : undefined
        if (queue) {
            queues.set(name, queue.queue)
            roomQueueIds.set(name, queue.queueId)
        }
        for (const building of [room.storage, room.terminal]) {
            objects.set(building.id, building)
            Apollo.res.register(building)
            if (queue) transferModule.bindTakeOver(queue.queueId, 'all', building.id)
        }
        return room
    }

    function addNuker(room, { contents = {}, built = true } = {}) {
        const nuker = new StructureNuker(room, contents)
        nukers.set(room.name, nuker)
        if (built) nuker.finishConstruction()
        return nuker
    }

    function startFastUpgrade(room, labModule) {
        stub('versions/beta/modules/labManage', { labModule })
        const { registerFastUpgrade, issueFastUpgrade } = load('versions/beta/modules/fastUpgrade')
        registerFastUpgrade()
        issueFastUpgrade(room.name)
    }

    function enableCreepSwaps(Creep, RoomPosition, PathFinder) {
        Object.assign(sandbox, { Creep, RoomPosition, PathFinder })
        const { mountCreepSwaps, resolveCreepSwaps } = load('versions/beta/prototypes/creeps/swap')
        mountCreepSwaps()
        return resolveCreepSwaps
    }

    function startQuickFill(room) {
        sandbox.Spawn = class { spawnCreep() { return C.OK } }
        const { issueQuickEnergyFill } = load('versions/beta/modules/quickEnergyFill')
        Apollo.proc.inRoom(room.name, () => issueQuickEnergyFill(room.name))
    }

    function register(room, { unload = false } = {}) {
        if (unload) issueCentralTransfer(room.name)
        allocationModule.register(room)
        allocationModule.issue()
        marketModule.issue(room.name)
    }

    function completeLocalMove(task) {
        const queue = queues.get(task.fromPos.roomName)
        const index = queue.indexOf(task)
        assert(index >= 0, 'local transfer must still be queued')
        queue.splice(index, 1)
        for (const { resourceType, amount } of task.content) {
            objects.get(task.fromId).store.change(resourceType, -amount)
            objects.get(task.toId).store.change(resourceType, amount)
            Apollo.res.signal(task.fromId, Apollo.res.CAPACITY, amount)
            Apollo.res.signal(task.toId, resourceType, amount)
        }
        task.callback?.()
    }

    function deliver(intent, { amount = intent.amount, history = 'both' } = {}) {
        const source = Game.rooms[intent.from].terminal
        const target = Game.rooms[intent.to].terminal
        let fee = Game.market.calcTransactionCost(amount, intent.from, intent.to)
        const operated = source.effects.find(effect => effect.effect === C.PWR_OPERATE_TERMINAL && effect.ticksRemaining > 0)
        if (operated) fee = Math.ceil(fee * C.POWER_INFO[C.PWR_OPERATE_TERMINAL].effect[operated.level - 1])
        source.store.change(intent.resource, -amount)
        source.store.change(C.RESOURCE_ENERGY, -fee)
        target.store.change(intent.resource, amount)
        source.cooldownUntil = intent.time + C.TERMINAL_COOLDOWN
        const receipt = { ...intent, amount, resourceType: intent.resource }
        if (history === 'both' || history === 'outgoing') Game.market.outgoingTransactions.unshift(receipt)
        if (history === 'both' || history === 'incoming') Game.market.incomingTransactions.unshift(receipt)
        return fee
    }

    return {
        addRoom, addNuker, issueNukerFill, issueCentralTransfer, startFastUpgrade, enableCreepSwaps, startQuickFill,
        setPlannedPerimeter: (roomName, positions) => plannedPerimeters.set(roomName, positions),
        reserveWorkPosition: (pos, type) => load('versions/beta/prototypes/creeps/workPositions').registerWorkPosition(pos, type),
        spawnDirections: (pos, type, roomName) => load('versions/beta/prototypes/creeps/workPositions').getWorkPositionSpawnDirections(pos, type, roomName),
        travelTo: (creep, pos, options) => load('versions/beta/prototypes/creeps/traveler').Traveler.travelTo(creep, pos, options),
        findTravelPath: (origin, destination, options, creep) => load('versions/beta/prototypes/creeps/traveler').Traveler.findTravelPath(origin, destination, options, creep),
        registerStructure(structure) {
            objects.set(structure.id, structure)
            Apollo.res.register(structure)
            return structure
        },
        transferModule, register, completeLocalMove, deliver, Game, Memory, Apollo, allocation,
        marketModule, attempts, shipments, marketQueries, queues, logs,
        available: (building, resource) => Apollo.res.query(building.id, resource),
        tick(time = Game.time + 1) {
            Game.time = time
            for (const nuker of nukers.values()) nuker.resolveLaunch()
            Apollo.proc.tick()
        }
    }
}

module.exports = { createWorld, C, Store }
