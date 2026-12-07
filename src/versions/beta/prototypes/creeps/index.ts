import { mountCreepTravelTo } from "./traveler"
import { mountCreepSwaps } from "./swap"

export function mountCreepPrototype() {
    mountCreepTravelTo()
    mountCreepSwaps()

    Creep.prototype.moveToRoom = function (roomName: string) {
        return this.travelTo(new RoomPosition(25, 25, roomName))
    }
}
