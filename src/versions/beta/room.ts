/** 发出进程以维护房间 */
import { Apollo as A } from '@/framework/apollo'
import { creepModule as C } from '@/modules/creep'
import { planModule as P } from '@/modules/plan'
import { marketModule as M } from './modules/market'
import { allocationModule } from './modules/allocation'
import { assertWithMsg, getFileNameAndLineNumber } from '@/utils'
import { isBelongingToQuickEnergyFilling, issueQuickEnergyFill } from './modules/quickEnergyFill'
import { registerCustomConstructions } from './config.construction'
import { issueHarvestSource } from './modules/harvestSource'
import { issueCentralTransfer } from './modules/centralTransfer'
import { issueDefendProc } from './modules/roomDefense'
import { issueFastUpgrade } from './modules/fastUpgrade'
import { issueLinkManage } from './modules/linkManage'
import { registerStoreForRoom } from './modules/registerStore'
import { issueHarvestMineral } from './modules/harvestMineral'
import { issueRepairStructure } from './modules/repairStructure'
import { issueBuildProc } from './modules/buildStructure'
import { issuePaintProc } from './modules/paintRampart'
import { getEnergy } from './modules/shared'
import { issueLabProc } from './modules/labManage'
import { issueFillProc } from './modules/normalEnergyFill'
import { issueSafeMode } from './modules/safeMode'
import { issueNukerFill } from './modules/nukerFill'

export function registerForRoom() {
    C.design('worker', {
        body: {
            1: [ CARRY, WORK, MOVE ], 
            3: [ CARRY, CARRY, WORK, WORK, MOVE, MOVE ], 
            5: [ CARRY, CARRY, CARRY, WORK, WORK, WORK, MOVE, MOVE, MOVE ], 
            6: [ CARRY, CARRY, CARRY, CARRY, WORK, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE ], 
            7: [ CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, WORK, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE ]
        }, 
        amount: 3, 
    })
}

export function issueForRoom(roomName: string) {
    A.proc.inRoom(roomName, () => issueRoomProcesses(roomName))
    allocationModule.register(Game.rooms[roomName])
    allocationModule.issue()
}

function issueRoomProcesses(roomName: string) {
    /** @NOTICE 需要房间视野 */
    const room = Game.rooms[roomName]

    assertWithMsg( !!room, getFileNameAndLineNumber() )

    /** 建筑规划 */
    registerCustomConstructions(roomName)
    /** 注册现有建筑 */
    registerStoreForRoom(roomName)

    // 房间可视化进程
    A.timer.add(Game.time + 1, (roomName, container) => {
        if ( container.cache === null )
            container.cache = P.visualize(roomName)
        else if ( !(Memory as any).notViz )
            new RoomVisual(roomName).import(container.cache)
    }, [roomName, { cache: null }], `可视化房间自动规划布局 ${roomName}`, 1)

    /** 资源状态输出 */
    // A.timer.add(Game.time + 1, roomName => A.res.print(roomName), [roomName], `输出房间 ${roomName} 资源状态`, 1)

    issueDefendProc(roomName)
    issueSafeMode(roomName)
    issueFillProc(roomName)
    issueBuildProc(roomName)
    issuePaintProc(roomName)
    issueLabProc(roomName)
    
    issueHarvestMineral(roomName)
    issueRepairStructure(roomName)

    /** Central Transfer 模块 */
    const transitLink = issueCentralTransfer(roomName)
    issueNukerFill(roomName)
    /** Source Harvest 模块 */
    const harvestSourceLinks = issueHarvestSource(roomName)
    /** Quick Energy Filling 模块 */
    const quickEnergyFillLinks = issueQuickEnergyFill(roomName)
    /** Fast Upgrade 模块 */
    const fastUpgradeLinks = issueFastUpgrade(roomName)
    /** Link Manage 模块 */
    issueLinkManage(roomName, [ ...harvestSourceLinks ], [ ...quickEnergyFillLinks, ...fastUpgradeLinks ], transitLink)

    /** Market 模块 */
    M.issue(roomName)

    /** 监测 TombStone */
    // ...
}
