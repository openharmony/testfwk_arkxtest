## Worker 脚本部署说明

> 本文档说明 `parallel` 模式（`-s executeMode parallel`）下 Worker 脚本的部署方式。`serial` 模式不需要 Worker 脚本。
>
> **静态版**（ArkTS `'use static'`）使用 EAWorker，**不需要** Worker 脚本文件。以下说明仅适用于**动态版**（`@ohos/hypium`）。

## 一键生成（推荐）

使用内置 CLI 工具自动生成 Worker 脚本并注册到 `build-profile.json5`：

```bash
# 在工程根目录执行（将 @ohos+hypium@1.0.31 替换为你实际安装的版本号）
node oh_modules/.ohpm/@ohos+hypium@1.0.31/oh_modules/@ohos/hypium/scripts/init-worker.js

# 或指定工程路径
node oh_modules/.ohpm/@ohos+hypium@1.0.31/oh_modules/@ohos/hypium/scripts/init-worker.js --project /path/to/project
```

> **版本号说明**：将命令中的 `@ohos+hypium@1.0.31` 替换为你实际安装的 hypium 版本号（从 1.0.31 起支持此功能）。可通过 `ls oh_modules/.ohpm/` 查看实际版本。

CLI 会自动：
1. 查找 `ohosTest` 目录
2. 在 `ohosTest/ets/worker/` 下生成 `__parallelWorker.ets`
3. 自动调整 `import testsuite` 路径
4. 在 `build-profile.json5` 的 `sourceOption.workers` 中注册

该命令是幂等的——多次运行不会重复生成或注册。

> 如果 ohpm 注册了 bin，也可以用 `npx @ohos/hypium init-worker` 执行。

## 手动部署（备选）

## 脚本用途

| 脚本 | 用途 | 创建者 |
|------|------|--------|
| `__parallelWorker.ets` | suite 级 Worker，执行分配到的测试套（抢占式，一次一个） | 主线程 `hypiumParallelTest` |

主线程通过脚本 URL `"entry_test/ets/worker/__parallelWorker.ets"` 创建 Worker。It 级并发使用同进程 Promise 池（无需单独脚本）。

## 文件放置

```
entry/
└── src/
    └── ohosTest/
        └── ets/
            ├── test/
            │   ├── List.test.ets          ← testsuite 入口
            │   └── Ability.test.ets       ← 测试用例
            └── worker/
                └── __parallelWorker.ets   ← Worker 脚本（CLI 自动生成）
```

## `__parallelWorker.ets` 脚本内容

```typescript
import { MessageEvents, ThreadWorkerGlobalScope, worker } from '@kit.ArkTS';
import { Hypium } from '@ohos/hypium';
import testsuite from '../test/List.test';

const workerPort: ThreadWorkerGlobalScope = worker.workerPort;

interface DelegatorArgs {
  parameters: Record<string, string>;
  bundleName?: string;
  testCaseNames?: string;
  testRunnerClassName?: string;
  moduleName?: string;
}

workerPort.onmessage = (e: MessageEvents) => {
  // abilityDelegatorArguments 跨 Worker postMessage 时可能因部分字段不可序列化而变成 null。
  // OhReport 的报告逻辑依赖 abilityDelegatorArguments !== null，因此保证非 null。
  let rawArgs: DelegatorArgs | null = e.data.abilityDelegatorArguments as DelegatorArgs | null;
  let parameters: Record<string, string> = (e.data.parameters as Record<string, string>) ?? {};
  let abilityDelegatorArguments: DelegatorArgs = rawArgs ?? { parameters: parameters };
  if (abilityDelegatorArguments.parameters === undefined || abilityDelegatorArguments.parameters === null) {
    abilityDelegatorArguments.parameters = parameters;
  }
  // delegator 不通过 postMessage 传递（不可序列化），Worker 线程内自行获取
  Hypium.hypiumParallelWorkerTest(
    null,
    abilityDelegatorArguments,
    testsuite,
    workerPort,
    e.data.assignedSuites
  );
};
```

## `build-profile.json5` 配置

在工程的 `build-profile.json5` 中注册 Worker 脚本（CLI 自动完成，也可手动配置）：

```json5
{
  "apiType": "stageMode",
  "targets": [
    {
      "name": "ohosTest",
      "config": {
        "buildOption": {
          "sourceOption": {
            "workers": [
              "./src/ohosTest/ets/worker/__parallelWorker.ets"
            ]
          }
        }
      }
    }
  ]
}
```

## 自定义 testsuite 导入路径

两个脚本中的 `import testsuite from '../test/List.test'` 需根据实际工程结构调整。`testsuite` 必须是测试用例的入口函数，与 `Hypium.hypiumTest` 调用时传入的 `testsuite` 一致。

```typescript
// 如果 List.test.ets 在不同位置，调整 import 路径：
import testsuite from '../../../test/List.test';  // 示例：更深层级
```

## 脚本无需修改

Worker 脚本是通用的——只负责接收消息并调用 `Hypium.hypiumParallelWorkerTest`，不含业务逻辑。框架的并发调度、报告缓冲、结果回传等全部由 hypium 内部处理。

## 验证部署

部署完成后，通过以下命令验证 parallel 模式是否正常工作：

```bash
hdc shell aa test -b com.example.myapplication -m entry_test \
  -s unittest OpenHarmonyTestRunner -s timeout 15000 -s executeMode parallel
```

日志中出现以下内容表示 Worker 脚本部署成功：

```
[Hypium] createParallelWorkerPromise parallel_worker_0, assigned=[...]
[Hypium] createParallelWorkerPromise parallel_worker_0 postMessage SENT
[Hypium] worker get message
[Hypium] hypiumParallelWorkerTest ENTER, worker=parallel_worker_0
```

如果日志中出现 `worker error` 或 Worker 脚本未找到的错误，请检查：
1. 脚本文件路径是否正确（`entry/src/ohosTest/ets/worker/` 下）
2. `build-profile.json5` 是否注册了 Worker 脚本
3. `import testsuite` 路径是否指向正确的测试入口文件
