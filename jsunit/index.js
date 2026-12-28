/*
 * Copyright (c) 2021-2024 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License")
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import Core from './src/core';
import { DEFAULT, TestType, Size, Level, TAG, PrintTag } from './src/Constant';
import DataDriver from './src/module/config/DataDriver';
import ExpectExtend from './src/module/assert/ExpectExtend';
import OhReport from './src/module/report/OhReport';
import SysTestKit from './src/module/kit/SysTestKit';
import { describe, beforeAll, beforeEach, afterEach, beforeEachIt, afterEachIt, afterAll, it, expect, beforeItSpecified, afterItSpecified, xdescribe, xit } from './src/interface';
import { MockKit, when } from './src/module/mock/MockKit';
import ArgumentMatchers from './src/module/mock/ArgumentMatchers';
import worker from '@ohos.worker';
import fs from '@ohos.file.fs';
import { SkipError, SuiteService, SpecService } from './src/service';

class Hypium {
    static context = new Map();
    static setData(data) {
        const core = Core.getInstance();
        const dataDriver = new DataDriver({ data });
        core.addService('dataDriver', dataDriver);
    }

    static setTimeConfig(systemTime) {
        SysTestKit.systemTime = systemTime;
    }
	
    static set(key, value) {
        Hypium.context.set(key, value);
    }

    static get(key) {
        return Hypium.context.get(key);
    }

    static hypiumTest(abilityDelegator, abilityDelegatorArguments, testsuite) {
        let executeMode = 'serial';
        let moduleName = 'entry_test';
        if (abilityDelegatorArguments !== null) {
            const params = abilityDelegatorArguments.parameters;
            executeMode = params['-s executeMode'] || params['executeMode'] || 'serial';
            moduleName = params['-m'] || params.module || params['-s module'] || moduleName;
        }
        console.info(`${TAG}  hypiumTest ENTER, mode=${executeMode}`);
        if (executeMode === 'parallel') {
            const scriptURL = moduleName + '/ets/worker/__parallelWorker.ets';
            console.info(`${TAG}  hypiumTest → hypiumParallelTest, scriptURL=${scriptURL}`);
            return Hypium.hypiumParallelTest(abilityDelegator, abilityDelegatorArguments, testsuite, scriptURL);
        }
        // serial 模式
        console.info(`${TAG}  hypiumTest → hypiumSerialTest`);
        return Hypium.hypiumSerialTest(abilityDelegator, abilityDelegatorArguments, testsuite);
    }

    /**
     * 串行执行模式入口（主线程，所有 suite 顺序执行）
     * - 所有 describe 在主线程按注册顺序串行执行
     * - 通过 core.execute() 触发 rootSuite.asyncRun
     */
    static hypiumSerialTest(abilityDelegator, abilityDelegatorArguments, testsuite) {
        console.info(`${TAG}, hypiumSerialTest call`);
        console.info(`${TAG}  hypiumSerialTest ENTER`);
        const core = Core.getInstance();
        const expectExtend = new ExpectExtend({
            'id': 'extend'
        });
        core.addService('expect', expectExtend);
        const ohReport = new OhReport({
            'delegator': abilityDelegator,
            'abilityDelegatorArguments': abilityDelegatorArguments
        });
        SysTestKit.delegator = abilityDelegator;
        core.addService('report', ohReport);
        core.init();
        core.subscribeEvent('spec', ohReport);
        core.subscribeEvent('suite', ohReport);
        core.subscribeEvent('task', ohReport);
        const configService = core.getDefaultService('config');
        if (abilityDelegatorArguments !== null) {
            let testParameters = configService.translateParams(abilityDelegatorArguments.parameters);
            console.info(`${TAG}parameters:${JSON.stringify(testParameters)}`);
            configService.setConfig(testParameters);
        }
        testsuite();
        core.execute(abilityDelegator);
    }

    /**
     * 并行测试执行入口（主线程调用）
     * 1. 调用 testsuite() 收集所有 suite 名称
     * 2. round-robin 分发 suite 到各 Worker
     * 3. 各 Worker 只执行分配到的 suite
     * 4. 收集所有 Worker 结果，在主线程按序输出报告
     *
     * @param abilityDelegator - abilityDelegator 实例
     * @param abilityDelegatorArguments - 命令行参数
     * @param testsuite - 测试套入口函数（主线程用，用于 suite 发现）
     * @param workerScriptUrl - 并行 Worker 脚本路径（用户需提供适配 testsuite 的脚本）
     * @param workerNum - Worker 数量（默认 4）
     */
    // Extracted from hypiumParallelTest: Phase 1 — Core setup + config + testsuite registration.
    static setupParallelTestCore(abilityDelegator, abilityDelegatorArguments, testsuite, workerNum, workerScriptUrl) {
        const core = Core.getInstance();
        core.addService('expect', new ExpectExtend({ 'id': 'extend' }));
        const ohReport = new OhReport({
            'delegator': abilityDelegator,
            'abilityDelegatorArguments': abilityDelegatorArguments
        });
        SysTestKit.delegator = abilityDelegator;
        core.addService('report', ohReport);
        core.init();
        core.subscribeEvent('spec', ohReport);
        core.subscribeEvent('suite', ohReport);
        core.subscribeEvent('task', ohReport);
        const configService = core.getDefaultService('config');
        if (abilityDelegatorArguments !== null) {
            configService.setConfig(configService.translateParams(abilityDelegatorArguments.parameters));
        }
        if (!configService.parallel.workerNum) {
            configService.parallel.workerNum = workerNum || Hypium.detectCpuCount();
        }
        if (!configService.parallel.maxConcurrency) {
            configService.parallel.maxConcurrency = 5;
        }
        workerNum = configService.parallel.workerNum;
        testsuite();
        return { core, ohReport, configService, workerNum };
    }

    // Prints final summary and calls finishTest.
    static printParallelFinalSummary(abilityDelegator, finalSummary, taskConsuming) {
        const hasFailure = finalSummary.failure > 0 || finalSummary.error > 0;
        const hasNoResults = finalSummary.total === 0;
        const reportCode = (hasFailure || hasNoResults) ? -1 : 0;
        let message =
            `\n${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + finalSummary.total +
            ', Failure: ' + finalSummary.failure +
            ', Error: ' + finalSummary.error +
            ', Pass: ' + finalSummary.pass +
            ', Ignore: ' + finalSummary.ignore +
            '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + reportCode +
            '\n' + `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + taskConsuming + '\n';
        console.info(`${message}`);
        abilityDelegator.printSync(message);
        console.info(`${TAG}, [end] parallel test`);
        abilityDelegator.finishTest('your test finished!!!', 0, () => { });
    }

    static async hypiumParallelTest(abilityDelegator, abilityDelegatorArguments, testsuite, workerScriptUrl, workerNum) {
        console.info(`${TAG}, hypiumParallelTest call, workerNum=${workerNum}, script=${workerScriptUrl}`);
        const { core, ohReport, configService } = Hypium.setupParallelTestCore(
            abilityDelegator, abilityDelegatorArguments, testsuite, workerNum, workerScriptUrl
        );
        workerNum = configService.parallel.workerNum || Hypium.detectCpuCount();
        const suiteService = core.getDefaultService('suite');
        const allSuiteIndices = suiteService.getAllTopLevelSuiteIndices();
        const nonParallelizableIndices = suiteService.collectTopLevelNonParallelizableSuites(suiteService.rootSuite, configService);
        const parallelSuiteIndices = allSuiteIndices.filter(idx => nonParallelizableIndices.indexOf(idx) === -1);

        if (allSuiteIndices.length === 0) {
            abilityDelegator.finishTest('your test finished!!!', 0, () => { });
            return;
        }
        if (parallelSuiteIndices.length === 0) {
            await core.fireEvents('task', 'taskStart');
            await suiteService.runSerialPhase(suiteService.rootSuite, core);
            await core.fireEvents('task', 'taskDone');
            return;
        }
        await core.fireEvents('task', 'taskStart');
        let startTime = await SysTestKit.getRealTime();
        const allResults = [];
        Hypium.preemptSuiteService = suiteService;
        await Hypium.runPreemptiveWorkers(
            parallelSuiteIndices, workerNum, testsuite,
            abilityDelegator, abilityDelegatorArguments, workerScriptUrl, allResults
        );
        Hypium.applyWorkerResultsToSuite(suiteService, allResults);
        const totalSpecCount = Hypium.countAllSpecs(suiteService);
        await Hypium.replayBufferedReports(abilityDelegator, allResults, totalSpecCount);
        const serialStartIndex = Hypium.countSpecStarts(allResults);
        if (nonParallelizableIndices.length > 0) {
            ohReport.setParallelMode(false);
            ohReport.index = serialStartIndex;
            const specService = core.getDefaultService('spec');
            if (specService) {
                specService.totalTest = totalSpecCount;
            }
            await suiteService.runSerialPhase(suiteService.rootSuite, core);
        }
        const finalSummary = Hypium.aggregateFinalSummary(allResults, nonParallelizableIndices, configService, suiteService);
        let endTime = await SysTestKit.getRealTime();
        Hypium.printParallelFinalSummary(abilityDelegator, finalSummary, endTime - startTime);
    }

    static countSpecStarts(allResults) {
        let count = 0;
        for (const result of allResults) {
            const reportBuffer = result.reportBuffer || [];
            for (const entry of reportBuffer) {
                if (entry.type === 'specStart') {
                    count++;
                }
            }
        }
        return count;
    }

    // Preemptive Worker scheduling: each ThreadWorker pulls one suite at a time.
    // Worker script unchanged — main thread sends one suite per postMessage,
    // receives results, then sends next suite or terminates worker.
    static preemptQueue = [];
    static preemptActive = 0;
    static preemptResults = [];
    static preemptWorkerScriptUrl = null;
    static preemptDelegator = null;
    static preemptArgs = null;
    static preemptWorkerDoneFlags = [];
    static preemptPartialBuffer = {};
    static preemptWorkerSuite = [];
    static preemptResolve = null;
    static preemptSuiteService = null;

    static async runPreemptiveWorkers(
        suiteDescs, workerNum, testsuite,
        abilityDelegator, abilityDelegatorArguments, workerScriptUrl, allResults
    ) {
        Hypium.preemptQueue = [...suiteDescs];
        Hypium.preemptActive = 0;
        Hypium.preemptResults = allResults;
        Hypium.preemptWorkerScriptUrl = workerScriptUrl;
        Hypium.preemptDelegator = abilityDelegator;
        Hypium.preemptArgs = abilityDelegatorArguments;
        const actual = Math.min(workerNum, suiteDescs.length);
        Hypium.preemptWorkerDoneFlags = new Array(actual).fill(false);
        Hypium.preemptPartialBuffer = {};
        Hypium.preemptWorkerSuite = new Array(actual).fill(null);
        return new Promise((resolve) => {
            Hypium.preemptResolve = resolve;
            for (let i = 0; i < actual; i++) {
                Hypium.spawnPreemptiveWorker(i);
            }
        });
    }

    static spawnPreemptiveWorker(workerIdx) {
        const workerName = `parallel_worker_${workerIdx}`;
        const firstIdx = Hypium.preemptQueue.shift();
        Hypium.preemptWorkerSuite[workerIdx] = firstIdx;
        Hypium.preemptActive++;
        let workerInstance;
        try {
            workerInstance = new worker.ThreadWorker(
                Hypium.preemptWorkerScriptUrl, { name: workerName }
            );
        } catch (e) {
            console.error(`${TAG}, Worker ${workerName} spawn failed: ${e?.message || e}`);
            Hypium.synthCrashResult(workerIdx, workerName);
            Hypium.markWorkerDone(workerIdx);
            return;
        }
        workerInstance.onmessage = function (e) {
            const data = e.data;
            if (data.isPartial) {
                if (!Hypium.preemptPartialBuffer[workerIdx]) {
                    Hypium.preemptPartialBuffer[workerIdx] = [];
                }
                Hypium.preemptPartialBuffer[workerIdx] =
                    Hypium.preemptPartialBuffer[workerIdx].concat(data.partialResults);
                return;
            }
            Hypium.preemptWorkerSuite[workerIdx] = null;
            const partials = Hypium.preemptPartialBuffer[workerIdx] || [];
            if (partials.length > 0) {
                data.reportBuffer = partials.concat(data.reportBuffer || []);
                Hypium.preemptPartialBuffer[workerIdx] = [];
            }
            Hypium.preemptResults.push(data);
            if (Hypium.preemptQueue.length > 0) {
                const nextIdx = Hypium.preemptQueue.shift();
                Hypium.preemptWorkerSuite[workerIdx] = nextIdx;
                Hypium.assignSuiteToWorker(workerInstance, workerName, nextIdx);
            } else {
                workerInstance.terminate();
                Hypium.markWorkerDone(workerIdx);
            }
        };
        workerInstance.onerror = function (e) {
            console.error(`${TAG}, Worker ${workerName} crash: ${JSON.stringify(e)}`);
            Hypium.synthCrashResult(workerIdx, workerName);
            workerInstance.terminate();
            Hypium.markWorkerDone(workerIdx);
        };
        Hypium.assignSuiteToWorker(workerInstance, workerName, firstIdx);
    }

    static assignSuiteToWorker(workerInstance, workerName, suiteIdx) {
        const baseParams = (Hypium.preemptArgs && Hypium.preemptArgs.parameters)
            ? Hypium.preemptArgs.parameters : {};
        workerInstance.postMessage({
            assignedSuites: [suiteIdx],
            abilityDelegatorArguments: Hypium.preemptArgs,
            parameters: baseParams
        });
    }

    static markWorkerDone(workerIdx) {
        if (Hypium.preemptWorkerDoneFlags[workerIdx] !== true) {
            Hypium.preemptWorkerDoneFlags[workerIdx] = true;
            Hypium.preemptActive--;
            console.info(`${TAG} preemptActive=${Hypium.preemptActive} (worker ${workerIdx} done)`);
            if (Hypium.preemptActive <= 0 && Hypium.preemptResolve) {
                const resolve = Hypium.preemptResolve;
                Hypium.preemptResolve = null;
                resolve();
            }
        }
    }

    static synthCrashResult(workerIdx, workerName) {
        const suiteIdx = Hypium.preemptWorkerSuite[workerIdx];
        if (suiteIdx === null || suiteIdx === undefined) {
            return;
        }
        Hypium.preemptWorkerSuite[workerIdx] = null;
        const suiteService = Hypium.preemptSuiteService;
        if (!suiteService) {
            return;
        }
        const suite = suiteService.rootSuite.childSuites[suiteIdx];
        if (!suite) {
            return;
        }
        const suiteDesc = suite.description;
        console.error(`${TAG} synthCrashResult: suite "${suiteDesc}" (index ${suiteIdx}) lost (worker ${workerName} crash)`);
        const specs = [];
        suiteService.getAllChildSuiteNum(suite, specs);
        const itItemList = [];
        const reportBuffer = [];
        for (let i = 0; i < specs.length; i++) {
            const spec = specs[i];
            itItemList.push({
                description: suiteDesc + '#' + spec.description,
                currentThreadName: workerName,
                result: -1
            });
            let msg = `\n${PrintTag.OHOS_REPORT_STATUS}: class=${suiteDesc}`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS}: current=${i + 1}`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS}: id=JS`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS}: numtests=${specs.length}`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS}: stream=Worker crashed (${workerName}), suite "${suiteDesc}" lost`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS}: test=${spec.description}`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS_CODE}: -1`;
            msg += `\n${PrintTag.OHOS_REPORT_STATUS}: consuming=0`;
            reportBuffer.push({ type: 'specDone', suiteDesc: suiteDesc, messages: [msg] });
        }
        Hypium.preemptResults.push({
            currentThreadName: workerName,
            summary: {
                total: specs.length, failure: 0, error: specs.length,
                pass: 0, ignore: 0, duration: 0, itItemList: itItemList
            },
            reportBuffer: reportBuffer,
            assignedSuites: [suiteIdx]
        });
    }

    /**
     * 汇总最终结果（worker 结果 + non-parallelizable 段结果）
     */
    static aggregateFinalSummary(allResults, nonParallelizableDescs, configService, suiteService) {
        const finalSummary = Hypium.aggregateParallelSummary(allResults);
        if (nonParallelizableDescs.length > 0) {
            const origAssigned = configService.parallel.assignedSuites;
            const origExecuteMode = configService.parallel.executeMode;
            configService.parallel.assignedSuites = nonParallelizableDescs;
            configService.parallel.executeMode = 'parallel';
            const nonParallelizableSummary = suiteService.getSummary();
            configService.parallel.assignedSuites = origAssigned;
            configService.parallel.executeMode = origExecuteMode;
            console.info(`${TAG}  hypiumParallelTest nonParallelizableSummary=${JSON.stringify(nonParallelizableSummary)}`);
            finalSummary.total += nonParallelizableSummary.total;
            finalSummary.failure += nonParallelizableSummary.failure;
            finalSummary.error += nonParallelizableSummary.error;
            finalSummary.pass += nonParallelizableSummary.pass;
            finalSummary.ignore += nonParallelizableSummary.ignore;
            finalSummary.duration += nonParallelizableSummary.duration;
        }
        return finalSummary;
    }

    /**
     * 并行 Worker 端的执行入口（Worker 脚本中调用）
     * 与 hypiumWorkerTest 的区别：支持 assignedSuites 过滤 + 并行缓冲报告
     *
     * 历史方案模式：Worker 顶层自行调用 abilityDelegatorRegistry.getAbilityDelegator() / getArguments()
     *              获取 delegator（worker 线程属于当前 ability，拿到的 delegator 是同一 IPC 代理），
     *              不依赖 postMessage 传 delegator（native 对象不可 structured clone）。
     *
     * 示例 Worker 脚本（参考 entry/src/ohosTest/ets/worker/Worker.ets）：
     *   import { abilityDelegatorRegistry } from '@kit.TestKit';
     *   import { Hypium } from '@ohos/hypium';
     *   import testsuite from '../test/List.test';
     *
     *   let abilityDelegator = abilityDelegatorRegistry.getAbilityDelegator();
     *   let abilityDelegatorArguments = abilityDelegatorRegistry.getArguments();
     *   const workerPort = worker.workerPort;
     *   workerPort.onmessage = function(e) {
     *       Hypium.hypiumParallelWorkerTest(abilityDelegator,
     *           abilityDelegatorArguments, testsuite, workerPort,
     *           e.data.assignedSuites);
     *   };
     */
    static hypiumParallelWorkerTest(abilityDelegator, abilityDelegatorArguments, testsuite, workerPort, assignedSuites) {
        console.info(`${TAG}, hypiumParallelWorkerTest call, worker=${workerPort.name}, assigned=${JSON.stringify(assignedSuites)}`);
        SysTestKit.workerPort = workerPort;
        const core = Core.getInstance();
        const expectExtend = new ExpectExtend({ 'id': 'extend' });
        const ohReport = new OhReport({
            'delegator': abilityDelegator,
            'abilityDelegatorArguments': abilityDelegatorArguments
        });
        SysTestKit.delegator = abilityDelegator;
        core.addService('expect', expectExtend);
        core.init();
        // 在 core.init() 之后注册 ohReport，覆盖默认 ReportService，
        // 使 getDefaultService('report') 返回 ohReport（含 isParallelWorker/reportBuffer 等并行字段）。
        // 注意：core.init() 内部只对已注册的 service 调用 init()，ohReport 在 init() 之后才注册，
        // 所以必须手动调用 ohReport.init(core)，否则 ohReport.suiteService/specService 为 undefined，
        // suiteStart/specStart 会抛 TypeError 导致 Worker 卡死。
        core.addService('report', ohReport);
        ohReport.init(core);
        core.subscribeEvent('spec', ohReport);
        core.subscribeEvent('suite', ohReport);
        core.subscribeEvent('task', ohReport);

        const configService = core.getDefaultService('config');
        if (abilityDelegatorArguments !== null) {
            let testParameters = configService.translateParams(abilityDelegatorArguments.parameters);
            configService.setConfig(testParameters);
        }
        // 防御性兜底：子 Worker 场景下 abilityDelegatorArguments 可能未传入 timeout，
        // configService.timeout 保持初始值 null，processFunc 中 +(null) 会得到 0，
        // 导致 setTimeout(fn, 0) 立即触发 "execute timeout 0ms"。这里显式补默认值。
        if (configService.timeout === undefined || configService.timeout === null) {
            configService.timeout = 5000;
        }
        // Directly read itWorkerBudget from raw parameters (bypasses KEYSET/translateParams
        configService.parallel.assignedSuites = assignedSuites;
        configService.parallel.executeMode = 'parallel';
        // OhReport 开启并行缓冲模式
        ohReport.setParallelMode(true);
        console.info(`${TAG}  hypiumParallelWorkerTest config set, executeMode=${configService.parallel.executeMode}, assignedSuites=${JSON.stringify(assignedSuites)}`);

        // 注册所有 suite（Worker 中再次调用 testsuite）
        testsuite();
        console.info(`${TAG}  hypiumParallelWorkerTest testsuite() done`);

        // 执行（仅 assignedSuites 中的 suite 会被执行）
        core.execute(abilityDelegator);
        console.info(`${TAG}  hypiumParallelWorkerTest core.execute() returned`);
    }

    static countAllSpecs(suiteService) {
        const allSpecs = [];
        suiteService.getAllChildSuiteNum(suiteService.rootSuite, allSpecs);
        return allSpecs.length;
    }

    /**
     * 主线程回放所有 Worker 缓冲的报告，统一重编 current 序号和 numtests。
     */
    static async replayBufferedReports(abilityDelegator, allResults, totalSpecCount) {
        console.info(`${TAG}  replayBufferedReports ENTER, allResults=${allResults.length}`);
        let globalCurrent = 0;
        for (const result of allResults) {
            const reportBuffer = result.reportBuffer || [];
            const currentMap = {};
            for (const entry of reportBuffer) {
                if (entry.type === 'taskDone') {
                    continue;
                }
                globalCurrent = Hypium.replayReportEntry(
                    entry, globalCurrent, currentMap, totalSpecCount, abilityDelegator
                );
            }
        }
        console.info(`${TAG}  replayBufferedReports EXIT, total replayed=${globalCurrent}`);
    }

    static replayReportEntry(entry, globalCurrent, currentMap, totalSpecCount, abilityDelegator) {
        let targetCurrent = globalCurrent;
        if (entry.type === 'specStart') {
            globalCurrent++;
            targetCurrent = globalCurrent;
            const origCurrent = Hypium.extractCurrentFromMessages(entry.messages);
            if (origCurrent > 0) {
                currentMap[origCurrent] = targetCurrent;
            }
        } else if (entry.type === 'specDone') {
            const origCurrent = Hypium.extractCurrentFromMessages(entry.messages);
            if (origCurrent > 0 && currentMap[origCurrent]) {
                targetCurrent = currentMap[origCurrent];
            }
        }
        const renumbered = Hypium.renumberReportEntry(entry, targetCurrent, totalSpecCount);
        for (const msg of renumbered.messages) {
            abilityDelegator.printSync(msg);
        }
        return globalCurrent;
    }

    static extractCurrentFromMessages(messages) {
        for (const msg of messages) {
            const result = Hypium.extractNumberAfter(msg, 'current=');
            if (result > 0) {
                return result;
            }
        }
        return 0;
    }

    static extractNumberAfter(text, prefix) {
        const idx = text.indexOf(prefix);
        if (idx < 0) {
            return 0;
        }
        let num = '';
        for (let i = idx + prefix.length; i < text.length; i++) {
            const ch = text[i];
            if (ch >= '0' && ch <= '9') {
                num += ch;
            } else {
                break;
            }
        }
        if (num.length === 0) {
            return 0;
        }
        return parseInt(num, 10);
    }

    // Replace current=N and numtests=N in report messages with global values.
    static renumberReportEntry(entry, globalCurrent, totalSpecCount) {
        const renumbered = [];
        for (const msg of entry.messages) {
            let updated = msg.replace(/OHOS_REPORT_STATUS: current=\d+/g,
                'OHOS_REPORT_STATUS: current=' + globalCurrent);
            updated = updated.replace(/OHOS_REPORT_STATUS: numtests=\d+/g,
                'OHOS_REPORT_STATUS: numtests=' + totalSpecCount);
            renumbered.push(updated);
        }
        return { type: entry.type, suiteDesc: entry.suiteDesc, messages: renumbered };
    }

    /**
     * 将 Worker 返回的 itItemList 结果回写到主线程 rootSuite 的 spec 对象，
     * 使主线程 getSummary() 能算出正确的 pass/failure/error 统计。
     * itItemList[].description 格式为 "suiteDesc#specDesc"，result: 0=pass, -1=error, -2=fail, -3=未执行。
     */
    static applyWorkerResultsToSuite(suiteService, allResults) {
        const rootSuite = suiteService.rootSuite;
        for (const result of allResults) {
            const suiteIdx = result.assignedSuites ? result.assignedSuites[0] : -1;
            const suiteItem = (suiteIdx >= 0 && suiteIdx < rootSuite.childSuites.length)
                ? rootSuite.childSuites[suiteIdx] : null;
            if (!suiteItem) {
                continue;
            }
            const itItemList = (result.summary && result.summary.itItemList) ? result.summary.itItemList : [];
            for (const itInfo of itItemList) {
                const desc = itInfo.description || '';
                const hashIdx = desc.indexOf('#');
                if (hashIdx === -1) {
                    continue;
                }
                const specDesc = desc.substring(hashIdx + 1);
                const specItem = suiteItem.specs.find(s => s.description === specDesc);
                if (!specItem) {
                    continue;
                }
                const r = itInfo.result;
                if (r === -1) {
                    specItem.error = new Error(`spec "${desc}" errored in worker`);
                    specItem.fail = undefined;
                    specItem.isSkip = false;
                } else if (r === -2) {
                    specItem.fail = new Error(`spec "${desc}" failed in worker`);
                    specItem.error = undefined;
                    specItem.isSkip = false;
                } else if (r === 0) {
                    specItem.pass = true;
                    specItem.fail = undefined;
                    specItem.error = undefined;
                    specItem.isSkip = false;
                }
                specItem.setResult();
                console.info(`${TAG}  applyWorkerResultsToSuite: synced "${desc}" result=${r}`);
            }
        }
    }

    static findSuiteByDesc(rootSuite, desc) {
        if (rootSuite.description === desc) {
            return rootSuite;
        }
        if (rootSuite.childSuites) {
            for (const child of rootSuite.childSuites) {
                const found = Hypium.findSuiteByDesc(child, desc);
                if (found) {
                    return found;
                }
            }
        }
        return null;
    }

    /**
     * 汇总所有 Worker 的 summary 结果
     */
    static aggregateParallelSummary(allResults) {
        const summary = { total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0 };
        for (const result of allResults) {
            const s = result.summary || {};
            summary.total += s.total || 0;
            summary.failure += s.failure || 0;
            summary.error += s.error || 0;
            summary.pass += s.pass || 0;
            summary.ignore += s.ignore || 0;
            summary.duration += s.duration || 0;
        }
        console.info(`${TAG}  aggregateParallelSummary result=${JSON.stringify(summary)}`);
        return summary;
    }

    // ------------------------------------------------------------------
    // Legacy ThreadWorker path (historical feature, preserved for
    static detectCpuCount() {
        try {
            const content = fs.readTextSync('/sys/devices/system/cpu/present');
            const trimmed = content.trim();
            const dashIdx = trimmed.indexOf('-');
            let cpu = 0;
            if (dashIdx > 0) {
                cpu = parseInt(trimmed.substring(dashIdx + 1), 10) -
                      parseInt(trimmed.substring(0, dashIdx), 10) + 1;
            } else {
                cpu = parseInt(trimmed, 10) + 1;
            }
            console.info(`${TAG} detectCpuCount: CPU cores=${cpu}`);
            if (cpu <= 0) {
                console.info(`${TAG} detectCpuCount: invalid, fallback=8`);
                return 8;
            }
            const result = Math.min(cpu, 8);
            if (cpu > 8) {
                console.info(`${TAG} detectCpuCount: capped to 8`);
            }
            return result;
        } catch (e) {
            console.info(`${TAG} detectCpuCount: failed, fallback=8`);
            return 8;
        }
    }

    // ------------------------------------------------------------------
    // Legacy ThreadWorker path (historical feature, preserved for
    // existing callers that invoke Hypium.hypiumInitWorkers directly).
    // Each worker runs the FULL testsuite; results are merged by
    // deduping the itItemList by description. Independent of
    // -s executeMode parallel (which uses hypiumParallelTest).
    // ------------------------------------------------------------------
    static async hypiumInitWorkers(abilityDelegator, scriptURL, workerNum = 8, params) {
        console.info(`${TAG}, hypiumInitWorkers call,${scriptURL}`);
        const workerPromiseArray = [];
        const startTime = await SysTestKit.getRealTime();
        for (let i = 0; i < workerNum; i++) {
            const workerPromise = Hypium.createWorkerPromise(scriptURL, i, params);
            workerPromiseArray.push(workerPromise);
        }
        const ret = { total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0 };
        Promise.all(workerPromiseArray).then(async (items) => {
            const allItemList = [];
            Hypium.handleWorkerTestResult(ret, allItemList, items);
            const retResult = { total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0 };
            Hypium.configWorkerItTestResult(retResult, allItemList);
            Hypium.printWorkerTestResult(abilityDelegator, allItemList);
            const endTime = await SysTestKit.getRealTime();
            const taskConsuming = endTime - startTime;
            const message = Hypium.buildWorkerFinalMessage(ret, retResult, taskConsuming);
            abilityDelegator.printSync(message);
            console.info(`${TAG}, [end] you worker test`);
            abilityDelegator.finishTest('you worker test finished!!!', 0, () => { });
        }).catch((e) => {
            console.info(`${TAG}, [end] error you worker test, ${JSON.stringify(e)}`);
            abilityDelegator.finishTest('you worker test error finished!!!', 0, () => { });
        }).finally(() => {
            console.info(`${TAG}, all promise finally end`);
        });
    }

    static buildWorkerFinalMessage(ret, retResult, taskConsuming) {
        const part1 = `\n${PrintTag.OHOS_REPORT_ALL_RESULT}: stream=Test run: ` +
            `runTimes: ${ret.total},total: ${retResult.total}, ` +
            `Failure: ${retResult.failure}, Error: ${retResult.error}, ` +
            `Pass: ${retResult.pass}, Ignore: ${retResult.ignore}`;
        const part2 = `\n${PrintTag.OHOS_REPORT_ALL_CODE}: ` +
            `${retResult.failure > 0 || retResult.error > 0 ? -1 : 0}`;
        const part3 = `\n${PrintTag.OHOS_REPORT_ALL_STATUS}: ` +
            `taskconsuming=${taskConsuming > 0 ? taskConsuming : ret.duration}`;
        return part1 + part2 + part3;
    }

    static createWorkerPromise(scriptURL, i, params) {
        console.info(`${TAG}, createWorkerPromiser, ${scriptURL}, ${i}`);
        const workerPromise = new Promise((resolve, reject) => {
            const workerInstance = new worker.ThreadWorker(scriptURL, { name: `worker_${i}` });
            console.info(`${TAG}, send data to worker`);
            workerInstance.postMessage(params);
            workerInstance.onmessage = function (e) {
                const currentThreadName = e.data?.currentThreadName;
                console.info(`${TAG}, receview data from ${currentThreadName}`);
                resolve(e.data?.summary);
                console.info(`${TAG}, ${currentThreadName} finish`);
                workerInstance.terminate();
            };
            workerInstance.onerror = function (e) {
                console.info(`${TAG}, worker error, ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };
            workerInstance.onmessageerror = function (e) {
                console.info(`${TAG}, worker message error, ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };
        });
        return workerPromise;
    }

    static handleWorkerTestResult(ret, allItemList, items) {
        console.info(`${TAG}, handleWorkerTestResult, ${JSON.stringify(items)}`);
        for (const { total, failure, error, pass, ignore, duration, itItemList } of items) {
            ret.total += total;
            ret.failure += failure;
            ret.error += error;
            ret.pass += pass;
            ret.ignore += ignore;
            ret.duration += duration;
            Hypium.handleItResult(allItemList, itItemList);
        }
    }

    static handleItResult(allItemList, itItemList) {
        for (const { currentThreadName, description, result } of itItemList) {
            const item = allItemList.find((it) => it.description === description);
            if (item) {
                if (item.result === 0) {
                    item.result = result;
                    item.currentThreadName = currentThreadName;
                }
            } else {
                allItemList.push({
                    description: description,
                    currentThreadName: currentThreadName,
                    result: result
                });
            }
        }
    }

    static configWorkerItTestResult(retResult, allItemList) {
        console.info(`${TAG}, configWorkerItTestResult, ${JSON.stringify(allItemList)}`);
        for (const { description, result } of allItemList) {
            console.info(`${TAG}, description, ${description}, result,${result}`);
            retResult.total++;
            if (result === 0) {
                retResult.pass++;
            } else if (result === -1) {
                retResult.error++;
            } else if (result === -2) {
                retResult.failure++;
            } else {
                retResult.ignore++;
            }
        }
    }

    static printWorkerTestResult(abilityDelegator, allItemList) {
        console.info(`${TAG}, printWorkerTestResult, ${JSON.stringify(allItemList)}`);
        let index = 1;
        for (const { description, result } of allItemList) {
            const itArray = description.split('#');
            let des = 'undefined';
            let itName = 'undefined';
            if (itArray.length > 1) {
                des = itArray[0];
                itName = itArray[1];
            } else if (itArray.length === 1) {
                des = itArray[0];
                itName = itArray[0];
            }
            let msg = `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: class=${des}`;
            msg += `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: test=${itName}`;
            msg += `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: current=${index}`;
            msg += `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: CODE=${result}`;
            abilityDelegator.printSync(msg);
            index++;
        }
    }

    static hypiumWorkerTest(abilityDelegator, abilityDelegatorArguments, testsuite, workerPort) {
        console.info(`${TAG}, hypiumWorkerTest call`);
        SysTestKit.workerPort = workerPort;
        let currentWorkerName = workerPort.name;
        console.info(`${TAG}, hypiumWorkerTest_currentWorkerName: ${currentWorkerName}`);
        Hypium.hypiumTest(abilityDelegator, abilityDelegatorArguments, testsuite);

    }

    static registerAssert(customAssertion) {
        const core = Core.getInstance();
        const expectService = core.getDefaultService('expect');
        let matchers = {};
        matchers[customAssertion.name] = customAssertion;
        expectService.addMatchers(matchers);
        expectService.customMatchers.push(customAssertion.name);
        console.info(`${TAG}success to register the ${customAssertion.name}`);
    }

    static unregisterAssert(customAssertion) {
        const core = Core.getInstance();
        const expectService = core.getDefaultService('expect');
        let customAssertionName = typeof customAssertion === 'function' ? customAssertion.name : customAssertion;
        expectService.removeMatchers(customAssertionName);
        console.info(`${TAG}success to unregister the ${customAssertionName}`);
    }

}

export {
    Hypium,
    Core,
    DEFAULT,
    TestType,
    Size,
    Level,
    DataDriver,
    ExpectExtend,
    OhReport,
    SysTestKit,
    describe, beforeAll, beforeEach, afterEach, beforeEachIt, afterEachIt, afterAll, it, expect, beforeItSpecified, afterItSpecified, xdescribe, xit,
    MockKit, when,
    ArgumentMatchers,
    SkipError
};