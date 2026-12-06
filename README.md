文档写在: https://raymondjiangs-personal-organizat.gitbook.io/screeps-apollo

核心思想是基于操作系统原理, 构建了一套框架. 在框架之上实现一系列模块.

## Bot 流程网页

运行 `npm run bot-flow`，打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)。可用 `BOT_FLOW_PORT` 修改端口。

页面读取当前工作区的 `src/` 与 `tsconfig.json`，保存后会自动重新分析调用、进程步骤和触发器。点开节点可沿调用链查看源码。流程反映 TypeScript 静态分析结果，Screeps 实例中的进程数量、当下分支和游戏状态由实际 tick 决定。
