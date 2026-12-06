export const allocation = {
    interval: 5,
    energy: {
        // 接收下限 < 发送后保留量 < Terminal 从 Storage 补能的下限
        receiveBelow: 4_000,
        receiveTarget: 6_000,
        sendAbove: 8_000
    },
    mineral: {
        storageReserve: 6_000,
        receiveBelow: 3_000,
        receiveTarget: 6_000
    }
}
