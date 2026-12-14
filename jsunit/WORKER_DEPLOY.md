# Worker 脚本部署说明

> 本文档说明 `worker` 模式（`-s executeMode worker`）下 ThreadWorker 脚本的部署方式。`async` 模式不需要 Worker 脚本。

## 脚本用途

| 脚本 | 用途 | 创建者 |
|------|------|--------|
| `__parallelWorker.ets` | suite 级 Worker，执行分配到的测试套 | 主线程 `hypiumParallelTest` |
| `__parallelItWorker.ets` | it 级子 Worker，执行单个 parallelizable 用例 | suite 级 Worker 内 `runConcurrentSpecsViaWorker` |

主线程通过脚本 URL `"entry_test/ets/worker/__parallelWorker.ets"` 创建 suite 级 Worker；it 级子 Worker 的 URL 由 suite 级 URL 自动推导（`__parallelWorker` → `__parallelItWorker`）。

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
                ├── __parallelWorker.ets   ← suite 级 Worker 脚本
                └── __parallelItWorker.ets ← it 级子 Worker 脚本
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
    e.data.assignedSuites,
    e.data.itWorkerScriptUrl
  );
};
```

## `__parallelItWorker.ets` 脚本内容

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
  // 与 __parallelWorker.ets 相同的 abilityDelegatorArguments 防御性处理
  let rawArgs: DelegatorArgs | null = e.data.abilityDelegatorArguments as DelegatorArgs | null;
  let parameters: Record<string, string> = (e.data.parameters as Record<string, string>) ?? {};
  let abilityDelegatorArguments: DelegatorArgs = rawArgs ?? { parameters: parameters };
  if (abilityDelegatorArguments.parameters === undefined || abilityDelegatorArguments.parameters === null) {
    abilityDelegatorArguments.parameters = parameters;
  }
  // delegator 不通过 postMessage 传递（不可序列化），Worker 线程内自行获取
  Hypium.hypiumParallelItWorkerTest(
    null,
    abilityDelegatorArguments,
    testsuite,
    workerPort,
    e.data.assignedSuites,
    e.data.assignedSpecs,
    e.data.itWorkerScriptUrl
  );
};
```

## `build-profile.json5` 配置

在工程的 `build-profile.json5` 中注册 Worker 脚本：

```json5
{
  "apiType": "stageMode",
  "buildOption": {
    "sourceOption": {
      "workers": [
        "entry/src/ohosTest/ets/worker/__parallelWorker.ets",
        "entry/src/ohosTest/ets/worker/__parallelItWorker.ets"
      ]
    }
  }
}
```

## 自定义 testsuite 导入路径

两个脚本中的 `import testsuite from '../test/List.test'` 需根据实际工程结构调整。`testsuite` 必须是测试用例的入口函数，与 `Hypium.hypiumTest` 调用时传入的 `testsuite` 一致。

```typescript
// 如果 List.test.ets 在不同位置，调整 import 路径：
import testsuite from '../../../test/List.test';  // 示例：更深层级
```

## 脚本无需修改

两个 Worker 脚本是通用的——它们只负责接收消息并调用 hypium 框架入口函数（`hypiumParallelWorkerTest` / `hypiumParallelItWorkerTest`），不包含任何业务逻辑。框架的并发调度、报告缓冲、结果回传等全部由 hypium 内部处理，脚本内容无需随测试用例变化而修改。

## 验证部署

部署完成后，通过以下命令验证 worker 模式是否正常工作：

```bash
hdc shell aa test -b com.example.myapplication -m entry_test \
  -s unittest OpenHarmonyTestRunner -s timeout 15000 -s executeMode worker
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
