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
import { SkipError } from './src/service';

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
        const executeMode = abilityDelegatorArguments !== null
            ? abilityDelegatorArguments.parameters['-s executeMode']
            : 'serial';
        console.info(`${TAG} hypiumTest: detected mode=${executeMode}`);
        console.info(`${TAG}  hypiumTest ENTER, mode=${executeMode}`);
        if (executeMode === 'async') {
            console.info(`${TAG}  hypiumTest → hypiumAsyncTest`);
            return Hypium.hypiumAsyncTest(abilityDelegator, abilityDelegatorArguments, testsuite);
        }
        if (executeMode === 'worker') {
            const scriptURL = 'entry_test/ets/worker/__parallelWorker.ets';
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
     * async 执行模式入口（主线程 Promise 并发池）
     * - 主线程执行，无需 Worker
     * - describe 级并发，通过 Promise 并发池限制同时 pending 的数量
     * - parallelizable=false 标注的 describe 在并发段完成后串行执行
     * - delegator 直接可用，无需 postMessage 序列化
     */
    static async hypiumAsyncTest(abilityDelegator, abilityDelegatorArguments, testsuite, maxConcurrency = 8) {
        console.info(`${TAG}, hypiumAsyncTest call, maxConcurrency=${maxConcurrency}`);
        console.info(`${TAG}  hypiumAsyncTest ENTER, maxConcurrency=${maxConcurrency}`);

        const core = Core.getInstance();
        core.addService('expect', new ExpectExtend({ 'id': 'extend' }));
        const ohReport = new OhReport({
            'delegator': abilityDelegator,
            'abilityDelegatorArguments': abilityDelegatorArguments
        });
        core.addService('report', ohReport);
        SysTestKit.delegator = abilityDelegator;
        core.init();
        core.subscribeEvent('spec', ohReport);
        core.subscribeEvent('suite', ohReport);
        core.subscribeEvent('task', ohReport);

        const configService = core.getDefaultService('config');
        if (abilityDelegatorArguments !== null) {
            configService.setConfig(configService.translateParams(abilityDelegatorArguments.parameters));
        }
        // 强制 async 模式
        configService.executeMode = 'async';
        // CLI -s maxConcurrency 优先；仅当 CLI 未提供时才使用函数参数传入的 maxConcurrency
        if (!configService.maxConcurrency) {
            configService.maxConcurrency = maxConcurrency;
        }

        // 注册所有 suite（describe 的 options 参数在此阶段解析，suite.isParallelizable 标注生效）
        testsuite();

        const suiteService = core.getDefaultService('suite');
        const rootSuite = suiteService.rootSuite;

        // 触发 taskStart 事件
        const asyncStartTime = await SysTestKit.getRealTime();
        await core.fireEvents('task', 'taskStart');
        console.info(`${TAG}  hypiumAsyncTest taskStart fired`);

        // async 并发池执行（内部含串行段衔接）
        console.info(`${TAG}  hypiumAsyncTest → asyncParallelRun START`);
        await rootSuite.asyncParallelRun(core);
        console.info(`${TAG}  hypiumAsyncTest → asyncParallelRun DONE`);
        const asyncEndTime = await SysTestKit.getRealTime();

        // 聚合 summary
        const summary = suiteService.getSummary();
        console.info(`${TAG} async summary: ${JSON.stringify(summary)}`);
        console.info(`${TAG}  hypiumAsyncTest summary=${JSON.stringify(summary)}`);


        // 输出最终结果
        const hasFailure = summary.failure > 0 || summary.error > 0;
        const message =
            `\n${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + summary.total +
            ', Failure: ' + summary.failure +
            ', Error: ' + summary.error +
            ', Pass: ' + summary.pass +
            ', Ignore: ' + summary.ignore +
            '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + (hasFailure ? -1 : 0) +
            '\n' + `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + (asyncEndTime - asyncStartTime) + '\n';
        console.info(`${message}`);
        abilityDelegator.printSync(message);

        console.info(`${TAG}, [end] async test`);
        console.info(`${TAG}  hypiumAsyncTest EXIT → finishTest`);
        abilityDelegator.finishTest('your test finished!!!', 0, () => { });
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
    static async hypiumParallelTest(abilityDelegator, abilityDelegatorArguments, testsuite, workerScriptUrl, workerNum = 8) {
        console.info(`${TAG}, hypiumParallelTest call, workerNum=${workerNum}, script=${workerScriptUrl}`);
        console.info(`${TAG}  hypiumParallelTest ENTER, workerNum=${workerNum}, script=${workerScriptUrl}`);

        // 阶段 1: 准备 Core 并调用 testsuite() 发现所有 suite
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
        // CLI -s maxConcurrency 优先；仅当 CLI 未提供时才使用函数参数传入的 workerNum
        if (!configService.maxConcurrency) {
            configService.maxConcurrency = workerNum;
        }
        workerNum = configService.maxConcurrency;
        // Record workerNum into configService so that runConcurrentSpecs can compute
        // the it-level pool size as floor(maxConcurrency / workerNum).
        configService.workerNum = workerNum;
        // Sub-Worker script URL for it-level concurrency (worker mode only).
        // Derived from the main parallel Worker script: __parallelWorker → __parallelItWorker
        configService.itWorkerScriptUrl = workerScriptUrl.replace('__parallelWorker', '__parallelItWorker');
        // Also cache on Hypium static so createParallelWorkerPromise can forward it
        Hypium.__itWorkerScriptUrl = configService.itWorkerScriptUrl;
        console.info(`${TAG}, hypiumParallelTest call, start testsuite`);

        testsuite(); // 注册所有 suite 到 core
        console.info(`${TAG}, hypiumParallelTest call, end testsuite`);

        // 阶段 2: 收集顶层 suite 描述名，排除 non-parallelizable describe 后 round-robin 分发
        const suiteService = core.getDefaultService('suite');
        console.info(`${TAG}, hypiumParallelTest call, end testsuite`);
        const allSuiteDescs = suiteService.getAllTopLevelSuiteDescs();
        const nonParallelizableDescs = suiteService.collectTopLevelNonParallelizableSuites(suiteService.rootSuite, configService);
        // 只把 parallelizable 的 suite 分发到 worker，non-parallelizable suite 留主线程串行执行
        const parallelSuiteDescs = allSuiteDescs.filter(desc => nonParallelizableDescs.indexOf(desc) === -1);
        console.info(`${TAG}, discovered ${allSuiteDescs.length} top-level suites: ${JSON.stringify(allSuiteDescs)}, nonParallelizable=${JSON.stringify(nonParallelizableDescs)}, parallel=${JSON.stringify(parallelSuiteDescs)}`);
        console.info(`${TAG}  hypiumParallelTest discovered ${allSuiteDescs.length} top-level suites, nonParallelizableDescs=${JSON.stringify(nonParallelizableDescs)}, parallelSuiteDescs=${JSON.stringify(parallelSuiteDescs)}`);

        if (allSuiteDescs.length === 0) {
            console.info(`${TAG}, no suites found, finishing`);
            abilityDelegator.finishTest('your test finished!!!', 0, () => { });
            return;
        }
        if (parallelSuiteDescs.length === 0) {
            // 所有 suite 都不可并发，直接主线程串行执行（不能回调 hypiumTest，否则 mode=worker 会死循环）
            // 注意：suite 级并发关闭，但 it 级并发仍然生效（parallelizable it 走子 Worker）。
            console.info(`${TAG}, all suites are non-parallelizable, running serially on main thread`);
            console.info(`${TAG}  hypiumParallelTest ALL NON-PARALLELIZABLE → serial execution`);
            await core.fireEvents('task', 'taskStart');
            await suiteService.runSerialPhase(suiteService.rootSuite, core);
            await core.fireEvents('task', 'taskDone');
            abilityDelegator.finishTest('your test finished!!!', 0, () => { });
            return;
        }
        if (parallelSuiteDescs.length === 1 || workerNum <= 1) {
            // 退化：只有1个 parallel suite 或 1 个 worker，不再走主线程串行，
            // 而是启动 1 个 Worker 执行该 suite（保持 worker 模式语义一致）。
            console.info(`${TAG}, single parallel suite or workerNum<=1, launching 1 worker`);
            console.info(`${TAG}  hypiumParallelTest SINGLE → 1 worker (parallelSuites=${parallelSuiteDescs.length}, workerNum=${workerNum})`);
            // 实际 Worker 数 = 1，suite 级并发度为 1，it 级并发可用满 maxConcurrency
            configService.workerNum = 1;
            await core.fireEvents('task', 'taskStart');
            // beforeAll 在主线程执行一次（Worker 跳过），用于设置系统级/文件级等可被 Worker 读取的外部状态
            await Hypium.runBeforeAllOnMainThread(suiteService, parallelSuiteDescs);
            const startTimeSingle = await SysTestKit.getRealTime();
            const singleBatch = parallelSuiteDescs;
            const workerPromise = Hypium.createParallelWorkerPromise(0, singleBatch, abilityDelegator, abilityDelegatorArguments, workerScriptUrl);
            const results = await Promise.allSettled([workerPromise]);
            const endTimeSingle = await SysTestKit.getRealTime();
            let allResults = [];
            for (const result of results) {
                if (result.status === 'fulfilled') {
                    allResults.push(result.value);
                } else {
                    console.error(`${TAG}, worker error: ${JSON.stringify(result.reason)}`);
                }
            }
            // afterAll 在主线程执行一次（Worker 跳过）
            await Hypium.runAfterAllOnMainThread(suiteService, parallelSuiteDescs);
            // 同步 Worker 的 itItemList 结果到主线程 rootSuite 的 spec 对象，
            // 使主线程 taskDone 的 getSummary() 能算出正确统计
            Hypium.applyWorkerResultsToSuite(suiteService, allResults);
            await Hypium.replayBufferedReports(abilityDelegator, allResults);
            if (nonParallelizableDescs.length > 0) {
                ohReport.setParallelMode(false);
                await suiteService.runSerialPhase(suiteService.rootSuite, core);
            }
            // 主线程未直接执行 spec，rootSuite.childSuites 的 duration 均为 0，
            // 导致 getSummary().duration=0 → taskconsuming=0。
            // 用 Worker summary 累加 duration；若为 0（父 Worker 仅分发不执行 spec），
            // 则用主线程实测耗时（worker 启动到完成）兜底。
            let workerDuration = 0;
            for (const r of allResults) {
                workerDuration += (r.summary && r.summary.duration) ? r.summary.duration : 0;
            }
            if (workerDuration === 0) {
                workerDuration = endTimeSingle - startTimeSingle;
            }
            Hypium.applyDurationToSuites(suiteService, allResults, workerDuration);
            await core.fireEvents('task', 'taskDone');
            abilityDelegator.finishTest('your test finished!!!', 0, () => { });
            return;
        }

        // 计算每个 Worker 负责的 parallel suite 列表（non-parallelizable suite 不分发）
        const suiteBatches = Hypium.distributeSuites(parallelSuiteDescs, workerNum);
        for (let i = 0; i < suiteBatches.length; i++) {
            console.info(`${TAG}, worker_${i} assigned suites: ${JSON.stringify(suiteBatches[i])}`);
        }
        console.info(`${TAG}  hypiumParallelTest suiteBatches=${JSON.stringify(suiteBatches)}, nonParallelizableDescs=${JSON.stringify(nonParallelizableDescs)}`);

        // 阶段 3: 启动所有 Worker 并发执行
        // beforeAll 在主线程执行一次（Worker 跳过），用于设置系统级/文件级等可被 Worker 读取的外部状态
        await Hypium.runBeforeAllOnMainThread(suiteService, parallelSuiteDescs);
        let startTime = await SysTestKit.getRealTime();
        // 实际并发运行的 suite 级 Worker 数（非空批次数），传播给每个 Worker
        const suiteWorkerCount = suiteBatches.filter(b => b.length > 0).length;
        let workerPromises = Hypium.createWorkerPromises(
            suiteBatches, workerNum, abilityDelegator, abilityDelegatorArguments, workerScriptUrl, suiteWorkerCount
        );
        console.info(`${TAG}  hypiumParallelTest all ${workerNum} worker promises created`);

        // 阶段 4: 等待所有 Worker 完成
        try {
            const results = await Promise.allSettled(workerPromises);
            console.info(`${TAG}, all workers completed`);
            console.info(`${TAG}  hypiumParallelTest ALL WORKERS COMPLETED, results=${results.length}`);
            let allResults = Hypium.collectFulfilledResults(results);
            console.info(`${TAG}  hypiumParallelTest fulfilled count=${allResults.length}`);

            // afterAll 在主线程执行一次（Worker 跳过）
            await Hypium.runAfterAllOnMainThread(suiteService, parallelSuiteDescs);

            // 同步 Worker 的 itItemList 结果到主线程 rootSuite 的 spec 对象，
            // 使主线程 taskDone 的 getSummary() 能算出正确统计
            Hypium.applyWorkerResultsToSuite(suiteService, allResults);

            // 阶段 5: 主线程按 suite 顺序回放所有 Worker 的缓冲报告
            console.info(`${TAG}  hypiumParallelTest → replayBufferedReports START`);
            await Hypium.replayBufferedReports(abilityDelegator, allResults);
            console.info(`${TAG}  hypiumParallelTest → replayBufferedReports DONE`);

            // 阶段 5.5: 主线程串行执行 non-parallelizable describe（worker 不执行 non-parallelizable suite）
            if (nonParallelizableDescs.length > 0) {
                console.info(`${TAG}  hypiumParallelTest → runSerialPhase START, nonParallelizableDescs=${JSON.stringify(nonParallelizableDescs)}`);
                // 关闭并行缓冲模式，让 non-parallelizable suite 的报告直接输出到 delegator
                ohReport.setParallelMode(false);
                await suiteService.runSerialPhase(suiteService.rootSuite, core);
                console.info(`${TAG}  hypiumParallelTest → runSerialPhase DONE`);
            }

            // 阶段 6: 汇总并输出最终结果（worker 结果 + non-parallelizable 段结果）
            const finalSummary = Hypium.aggregateFinalSummary(
                allResults, nonParallelizableDescs, configService, suiteService
            );
            console.info(`${TAG}  hypiumParallelTest finalSummary=${JSON.stringify(finalSummary)}`);
            let endTime = await SysTestKit.getRealTime();
            const taskConsuming = endTime - startTime;
            const hasFailure = finalSummary.failure > 0 || finalSummary.error > 0;
            let message =
                `\n${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + finalSummary.total +
                ', Failure: ' + finalSummary.failure +
                ', Error: ' + finalSummary.error +
                ', Pass: ' + finalSummary.pass +
                ', Ignore: ' + finalSummary.ignore +
                '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + (hasFailure ? -1 : 0) +
                '\n' + `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + taskConsuming + '\n';
            console.info(`${message}`);
            abilityDelegator.printSync(message);
            console.info(`${TAG}, [end] parallel test`);
            console.info(`${TAG}  hypiumParallelTest EXIT → finishTest`);
            abilityDelegator.finishTest('your test finished!!!', 0, () => { });
        } catch (e) {
            console.error(`${TAG}, parallel test error: ${JSON.stringify(e)}`);
            abilityDelegator.finishTest('your test finished!!!', 0, () => { });
        }
    }

    /**
     * 创建所有并行 Worker 的 Promise 列表（空批次 worker 空跑）
     */
    static createWorkerPromises(suiteBatches, workerNum, abilityDelegator, abilityDelegatorArguments, workerScriptUrl, suiteWorkerCount) {
        const workerPromises = [];
        for (let i = 0; i < workerNum; i++) {
            const assignedSuites = suiteBatches[i];
            if (assignedSuites.length === 0) {
                workerPromises.push(Promise.resolve({
                    currentThreadName: `worker_${i}`,
                    summary: { total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0 },
                    reportBuffer: [],
                    assignedSuites: []
                }));
            } else {
                workerPromises.push(Hypium.createParallelWorkerPromise(
                    i, assignedSuites, abilityDelegator, abilityDelegatorArguments, workerScriptUrl, suiteWorkerCount
                ));
            }
        }
        return workerPromises;
    }

    /**
     * 从 Promise.allSettled 结果中收集 fulfilled 的 value
     */
    static collectFulfilledResults(results) {
        const allResults = [];
        for (const result of results) {
            if (result.status === 'fulfilled') {
                allResults.push(result.value);
            } else {
                console.error(`${TAG}, worker error: ${JSON.stringify(result.reason)}`);
            }
        }
        return allResults;
    }

    /**
     * 汇总最终结果（worker 结果 + non-parallelizable 段结果）
     */
    static aggregateFinalSummary(allResults, nonParallelizableDescs, configService, suiteService) {
        const finalSummary = Hypium.aggregateParallelSummary(allResults);
        if (nonParallelizableDescs.length > 0) {
            const origAssigned = configService.assignedSuites;
            const origExecuteMode = configService.executeMode;
            configService.assignedSuites = nonParallelizableDescs;
            configService.executeMode = 'worker';
            const nonParallelizableSummary = suiteService.getSummary();
            configService.assignedSuites = origAssigned;
            configService.executeMode = origExecuteMode;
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
     * Round-robin 分发 suite 列表到 workerNum 个 Worker
     * worker i 获得 suites[i], suites[i+workerNum], suites[i+2*workerNum], ...
     */
    static distributeSuites(allSuiteDescs, workerNum) {
        const batches = [];
        for (let i = 0; i < workerNum; i++) {
            batches.push([]);
        }
        for (let idx = 0; idx < allSuiteDescs.length; idx++) {
            batches[idx % workerNum].push(allSuiteDescs[idx]);
        }
        return batches;
    }

    /**
     * 创建单个并行 Worker 的 Promise
     * Worker 脚本由用户提供，需 import testsuite 并调用 hypiumParallelWorkerTest
     */
    static createParallelWorkerPromise(workerIdx, assignedSuites, abilityDelegator, abilityDelegatorArguments, workerScriptUrl, suiteWorkerCount = 1) {
        return new Promise((resolve, reject) => {
            const workerName = `parallel_worker_${workerIdx}`;
            console.info(`${TAG}, createParallelWorkerPromise ${workerName}, assigned=${JSON.stringify(assignedSuites)}`);
            console.info(`${TAG}  createParallelWorkerPromise ${workerName}, assigned=${JSON.stringify(assignedSuites)}`);
            console.info(`${TAG}, z  createParallelWorkerPromise bigin !!!!!!!   ` + workerScriptUrl);
            const workerInstance = new worker.ThreadWorker(workerScriptUrl, { name: workerName });
            console.info(`${TAG}, createParallelWorkerPromise over!!!!!!!`);

            workerInstance.onmessage = function (e) {
                console.info(`${TAG}, receive data from ${workerName}: ${JSON.stringify(e.data)}`);
                console.info(`${TAG}  createParallelWorkerPromise ${workerName} ONMESSAGE, summary=${JSON.stringify(e.data?.summary)}`);
                resolve(e.data);
                workerInstance.terminate();
            };
            workerInstance.onerror = function (e) {
                console.error(`${TAG}, worker error ${workerName}: ${JSON.stringify(e)}`);
                console.error(`${TAG}  createParallelWorkerPromise ${workerName} ONERROR: ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };
            workerInstance.onmessageerror = function (e) {
                console.error(`${TAG}, worker message error ${workerName}: ${JSON.stringify(e)}`);
                console.error(`${TAG}  createParallelWorkerPromise ${workerName} ONMESSAGEERROR: ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };

            // 向 Worker 发送初始化参数（只传可序列化的纯数据，不传 AbilityDelegator 等 native 对象）
            // Worker 端在顶层自行通过 abilityDelegatorRegistry.getAbilityDelegator() 获取 delegator
            // 注入 '-s suiteWorkerCount'：Worker 端 hypiumParallelWorkerTest 通过 translateParams
            //（KEYSET 含该 key）解析 parameters 落入 configService.suiteWorkerCount，
            // 因此无需修改用户侧 __parallelWorker.ets。
            const baseParams = (abilityDelegatorArguments && abilityDelegatorArguments.parameters) ? abilityDelegatorArguments.parameters : {};
            const paramsWithCount = Object.assign({}, baseParams, { '-s suiteWorkerCount': String(suiteWorkerCount) });
            const argsWithCount = abilityDelegatorArguments ?
                Object.assign({}, abilityDelegatorArguments, { parameters: paramsWithCount }) : null;
            workerInstance.postMessage({
                assignedSuites: assignedSuites,
                abilityDelegatorArguments: argsWithCount,
                parameters: paramsWithCount,
                itWorkerScriptUrl: Hypium.__itWorkerScriptUrl || null,
                suiteWorkerCount: suiteWorkerCount
            });
            console.info(`${TAG}  createParallelWorkerPromise ${workerName} postMessage SENT`);
        });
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
    static hypiumParallelWorkerTest(abilityDelegator, abilityDelegatorArguments, testsuite, workerPort, assignedSuites, itWorkerScriptUrl, suiteWorkerCount) {
        console.info(`${TAG}, hypiumParallelWorkerTest call, worker=${workerPort.name}, assigned=${JSON.stringify(assignedSuites)}`);
        console.info(`${TAG}  hypiumParallelWorkerTest ENTER, worker=${workerPort.name}, assigned=${JSON.stringify(assignedSuites)}`);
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
        configService.assignedSuites = assignedSuites;
        configService.executeMode = 'worker';
        // Propagate sub-Worker script URL for it-level concurrency
        configService.itWorkerScriptUrl = itWorkerScriptUrl || null;
        Hypium.__itWorkerScriptUrl = configService.itWorkerScriptUrl;
        // 实际并发运行的 suite 级 Worker 数（主线程传播）。
        // 优先使用 parameters 通道注入的值（'-s suiteWorkerCount' → translateParams → setConfig，
        // 见 createParallelWorkerPromise），函数参数仅在未注入时兜底。
        if (!configService.suiteWorkerCount) {
            configService.suiteWorkerCount = suiteWorkerCount || 1;
        }
        // OhReport 开启并行缓冲模式
        ohReport.setParallelMode(true);
        console.info(`${TAG}  hypiumParallelWorkerTest config set, executeMode=${configService.executeMode}, assignedSuites=${JSON.stringify(assignedSuites)}`);

        // 注册所有 suite（Worker 中再次调用 testsuite）
        testsuite();
        console.info(`${TAG}  hypiumParallelWorkerTest testsuite() done`);

        // 执行（仅 assignedSuites 中的 suite 会被执行）
        core.execute(abilityDelegator);
        console.info(`${TAG}  hypiumParallelWorkerTest core.execute() returned`);
    }

    /**
     * 创建 it 级子 Worker 的 Promise（worker 模式下 it 级并发）
     * 每个并发 it 启动一个子 Worker，子 Worker 只执行 assignedSuites + assignedSpecs 指定的单个 it
     * 子 Worker 内重新注册 testsuite()，通过 assignedSpecs 过滤只保留目标 it
     */
    static createParallelItWorkerPromise(workerIdx, suiteDesc, specDesc, abilityDelegatorArguments, itWorkerScriptUrl) {
        return new Promise((resolve, reject) => {
            const workerName = `parallel_it_worker_${workerIdx}`;
            console.info(`${TAG}, createParallelItWorkerPromise ${workerName}, suite=${suiteDesc}, spec=${specDesc}`);
            console.info(`${TAG}  createParallelItWorkerPromise ${workerName}, suite=${suiteDesc}, spec=${specDesc}, script=${itWorkerScriptUrl}`);

            const workerInstance = new worker.ThreadWorker(itWorkerScriptUrl, { name: workerName });

            workerInstance.onmessage = function (e) {
                console.info(`${TAG}, receive data from ${workerName}: ${JSON.stringify(e.data)}`);
                console.info(`${TAG}  createParallelItWorkerPromise ${workerName} ONMESSAGE, summary=${JSON.stringify(e.data?.summary)}`);
                resolve(e.data);
                workerInstance.terminate();
            };
            workerInstance.onerror = function (e) {
                console.error(`${TAG}, it-worker error ${workerName}: ${JSON.stringify(e)}`);
                console.error(`${TAG}  createParallelItWorkerPromise ${workerName} ONERROR: ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };
            workerInstance.onmessageerror = function (e) {
                console.error(`${TAG}, it-worker message error ${workerName}: ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };

            // 向子 Worker 发送初始化参数（纯数据，无 native 对象）
            workerInstance.postMessage({
                assignedSuites: [suiteDesc],
                assignedSpecs: [specDesc],
                abilityDelegatorArguments: abilityDelegatorArguments,
                itWorkerScriptUrl: itWorkerScriptUrl
            });
            console.info(`${TAG}  createParallelItWorkerPromise ${workerName} postMessage SENT`);
        });
    }

    /**
     * it 级子 Worker 端的执行入口（子 Worker 脚本中调用）
     * 与 hypiumParallelWorkerTest 的区别：额外支持 assignedSpecs 过滤，只执行单个 it
     * 子 Worker 内重新调用 testsuite() 注册所有 suite，但通过 assignedSuites + assignedSpecs
     * 双重过滤，最终只执行指定的单个 spec（含完整 hook 链）
     */
    static hypiumParallelItWorkerTest(abilityDelegator, abilityDelegatorArguments, testsuite, workerPort, assignedSuites, assignedSpecs, itWorkerScriptUrl) {
        console.info(`${TAG}, hypiumParallelItWorkerTest call, worker=${workerPort.name}, suites=${JSON.stringify(assignedSuites)}, specs=${JSON.stringify(assignedSpecs)}`);
        console.info(`${TAG}  hypiumParallelItWorkerTest ENTER, worker=${workerPort.name}, suites=${JSON.stringify(assignedSuites)}, specs=${JSON.stringify(assignedSpecs)}`);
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
        // 设置 worker 执行模式 + assignedSuites + assignedSpecs（双重过滤）
        configService.assignedSuites = assignedSuites;
        configService.assignedSpecs = assignedSpecs;
        // CRITICAL: sub-Worker must execute in serial mode to avoid infinite recursion.
        // The it-level concurrency dispatch (runConcurrentSpecsViaWorker) only runs in
        // 'worker' mode; if we keep executeMode='worker' here, the assigned spec (which
        // has isParallelizable=true) would be grouped into concurrentSpecs and trigger another
        // round of sub-Worker spawning, causing infinite recursion. By forcing 'serial',
        // the spec is grouped into serialSpecs and executed directly with the full hook
        // chain (beforeAll/beforeEach/afterEach/afterAll).
        configService.executeMode = 'serial';
        configService.itWorkerScriptUrl = itWorkerScriptUrl || null;
        Hypium.__itWorkerScriptUrl = configService.itWorkerScriptUrl;
        // OhReport 开启并行缓冲模式
        ohReport.setParallelMode(true);
        console.info(`${TAG}  hypiumParallelItWorkerTest config set, executeMode=${configService.executeMode}, assignedSuites=${JSON.stringify(assignedSuites)}, assignedSpecs=${JSON.stringify(assignedSpecs)}`);

        // 注册所有 suite（Worker 中再次调用 testsuite），assignedSpecs 过滤只保留目标 it
        testsuite();
        console.info(`${TAG}  hypiumParallelItWorkerTest testsuite() done`);

        // 执行（仅 assignedSuites + assignedSpecs 指定的 spec 会被执行）
        core.execute(abilityDelegator);
        console.info(`${TAG}  hypiumParallelItWorkerTest core.execute() returned`);
    }


    /**
     * 主线程回放所有 Worker 缓冲的报告
     * 各 Worker 的 suite 不重叠（round-robin 分发），按各 Worker 的缓冲顺序输出即可
     */
    static async replayBufferedReports(abilityDelegator, allResults) {
        console.info(`${TAG}  replayBufferedReports ENTER, allResults=${allResults.length}`);
        for (const result of allResults) {
            const reportBuffer = result.reportBuffer || [];
            console.info(`${TAG}  replayBufferedReports worker=${result.currentThreadName}, bufferEntries=${reportBuffer.length}`);
            for (const entry of reportBuffer) {
                // taskDone 条目包含 OHOS_REPORT_RESULT/OHOS_REPORT_CODE/OHOS_REPORT_STATUS 汇总信息，
                // 主线程（hypiumParallelTest）会基于 allResults 自行计算并打印最终汇总，
                // 此处回放 taskDone 会导致 OHOS_REPORT_RESULT 打印两遍，因此跳过。
                if (entry.type === 'taskDone') {
                    console.info(`${TAG}  replayBufferedReports SKIP taskDone entry (main thread will print final summary)`);
                    continue;
                }
                console.info(`${TAG}  replayBufferedReports REPLAY entry type=${entry.type}, suiteDesc=${entry.suiteDesc || ''}, msgs=${entry.messages?.length || 0}`);
                for (const msg of entry.messages) {
                    abilityDelegator.printSync(msg);
                }
            }
        }
        console.info(`${TAG}  replayBufferedReports EXIT`);
    }

    /**
     * 将 Worker 返回的 itItemList 结果回写到主线程 rootSuite 的 spec 对象，
     * 使主线程 getSummary() 能算出正确的 pass/failure/error 统计。
     * itItemList[].description 格式为 "suiteDesc#specDesc"，result: 0=pass, -1=error, -2=fail, -3=未执行。
     */
    static applyWorkerResultsToSuite(suiteService, allResults) {
        const rootSuite = suiteService.rootSuite;
        for (const result of allResults) {
            const itItemList = (result.summary && result.summary.itItemList) ? result.summary.itItemList : [];
            for (const itInfo of itItemList) {
                const desc = itInfo.description || '';
                const hashIdx = desc.indexOf('#');
                if (hashIdx === -1) {
                    continue;
                }
                const suiteDesc = desc.substring(0, hashIdx);
                const specDesc = desc.substring(hashIdx + 1);
                const suiteItem = Hypium.findSuiteByDesc(rootSuite, suiteDesc);
                if (!suiteItem) {
                    console.info(`${TAG}  applyWorkerResultsToSuite: suite "${suiteDesc}" not found in rootSuite`);
                    continue;
                }
                const specItem = suiteItem.specs.find(s => s.description === specDesc);
                if (!specItem) {
                    console.info(`${TAG}  applyWorkerResultsToSuite: spec "${specDesc}" not found in suite "${suiteDesc}"`);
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

    /**
     * 把 Worker 执行耗时同步到主线程 rootSuite 对应的 childSuite.duration，
     * 使主线程 getSummary()（traversalResults 遍历 childSuite 时 obj.duration += suite.duration）
     * 能算出非 0 的 taskconsuming。
     *
     * 策略：
     *   1. 优先使用各 Worker summary.duration 累加值；
     *   2. 若 Worker summary.duration 全为 0（父 Worker 仅分发不执行 spec），则用主线程实测
     *      elapsedDuration 兜底，按各 Worker assignedSuites 数量比例分摊到对应 childSuite。
     *
     * @param suiteService - 主线程 SuiteService
     * @param allResults - 各 Worker 返回的 result 数组
     * @param elapsedDuration - 主线程实测总耗时（worker 启动到完成），仅当 Worker duration 全 0 时使用
     */
    static applyDurationToSuites(suiteService, allResults, elapsedDuration) {
        const rootSuite = suiteService.rootSuite;
        let workerDurationSum = 0;
        for (const r of allResults) {
            workerDurationSum += (r.summary && r.summary.duration) ? r.summary.duration : 0;
        }
        console.info(`${TAG}  applyDurationToSuites: workerDurationSum=${workerDurationSum}, elapsedDuration=${elapsedDuration}`);
        if (workerDurationSum > 0) {
            // 各 Worker summary.duration 已经是该 Worker 执行 assignedSuites 的总耗时，
            // 直接加到该 Worker 分配到的 childSuite 上（每个 childSuite 只会被一个 Worker 执行）
            for (const r of allResults) {
                const assignedSuites = r.assignedSuites || [];
                const dur = (r.summary && r.summary.duration) ? r.summary.duration : 0;
                Hypium.applyDurationToAssignedSuites(rootSuite, assignedSuites, dur, '');
            }
        } else if (elapsedDuration > 0) {
            // 父 Worker 仅分发，summary.duration=0，用主线程实测耗时按 assignedSuites 数量均摊
            let totalAssigned = 0;
            for (const r of allResults) {
                totalAssigned += (r.assignedSuites || []).length;
            }
            if (totalAssigned === 0) {
                totalAssigned = 1;
            }
            for (const r of allResults) {
                const assignedSuites = r.assignedSuites || [];
                const share = Math.floor(elapsedDuration * assignedSuites.length / totalAssigned);
                Hypium.applyDurationToAssignedSuites(rootSuite, assignedSuites, share, ' (elapsed share)');
            }
        }
    }

    // Apply duration to each assigned suite, logging the update.
    static applyDurationToAssignedSuites(rootSuite, assignedSuites, duration, label) {
        for (const suiteDesc of assignedSuites) {
            const suiteItem = Hypium.findSuiteByDesc(rootSuite, suiteDesc);
            if (suiteItem) {
                suiteItem.duration = (suiteItem.duration || 0) + duration;
                console.info(`${TAG}  applyDurationToSuites: suite "${suiteDesc}" duration += ${duration}${label} → ${suiteItem.duration}`);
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
     * 在主线程为指定 parallel suite 列表各执行一次 beforeAll。
     * Worker 线程的 asyncRun 会跳过 beforeAll，保证 beforeAll 只在主线程执行一次。
     * 适用于设置系统级/文件级等可被各 Worker 读取的外部状态。
     */
    static async runBeforeAllOnMainThread(suiteService, parallelSuiteDescs) {
        console.info(`${TAG}  runBeforeAllOnMainThread ENTER, suites=${JSON.stringify(parallelSuiteDescs)}`);
        for (const suiteDesc of parallelSuiteDescs) {
            const suiteItem = Hypium.findSuiteByDesc(suiteService.rootSuite, suiteDesc);
            if (!suiteItem) {
                console.info(`${TAG}  runBeforeAllOnMainThread: suite "${suiteDesc}" not found, skip`);
                continue;
            }
            if (suiteItem.beforeAll && suiteItem.beforeAll.length > 0) {
                console.info(`${TAG}  runBeforeAllOnMainThread: suite "${suiteDesc}" run ${suiteItem.beforeAll.length} beforeAll hooks`);
                try {
                    await suiteItem.runAsyncHookFunc('beforeAll');
                } catch (error) {
                    console.error(`${TAG} runBeforeAllOnMainThread error in suite "${suiteDesc}": ${error?.stack}`);
                    suiteItem.hookError = error;
                }
            }
        }
        console.info(`${TAG}  runBeforeAllOnMainThread EXIT`);
    }

    /**
     * 在主线程为指定 parallel suite 列表各执行一次 afterAll。
     * Worker 线程的 asyncRun 会跳过 afterAll，保证 afterAll 只在主线程执行一次。
     */
    static async runAfterAllOnMainThread(suiteService, parallelSuiteDescs) {
        console.info(`${TAG}  runAfterAllOnMainThread ENTER, suites=${JSON.stringify(parallelSuiteDescs)}`);
        for (const suiteDesc of parallelSuiteDescs) {
            const suiteItem = Hypium.findSuiteByDesc(suiteService.rootSuite, suiteDesc);
            if (!suiteItem) {
                console.info(`${TAG}  runAfterAllOnMainThread: suite "${suiteDesc}" not found, skip`);
                continue;
            }
            if (suiteItem.afterAll && suiteItem.afterAll.length > 0) {
                console.info(`${TAG}  runAfterAllOnMainThread: suite "${suiteDesc}" run ${suiteItem.afterAll.length} afterAll hooks`);
                try {
                    await suiteItem.runAsyncHookFunc('afterAll');
                } catch (error) {
                    console.error(`${TAG} runAfterAllOnMainThread error in suite "${suiteDesc}": ${error?.stack}`);
                }
            }
        }
        console.info(`${TAG}  runAfterAllOnMainThread EXIT`);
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

    static async hypiumInitWorkers(abilityDelegator, scriptURL, workerNum = 8, params) {
        console.info(`${TAG}, hypiumInitWorkers call,${scriptURL}`);
        let workerPromiseArray = [];

        // 开始统计时间
        let startTime = await SysTestKit.getRealTime();
        for (let i = 0; i < workerNum; i++) {
            // 创建worker线程
            const workerPromise = Hypium.createWorkerPromise(scriptURL, i, params);
            workerPromiseArray.push(workerPromise);
        }
        const ret = {total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0};
        Promise.all(workerPromiseArray).then(async (items) => {
            console.info(`${TAG}, all result from workers, ${JSON.stringify(items)}`);
            let allItemList = new Array();
            // 统计执行结果
            Hypium.handleWorkerTestResult(ret, allItemList, items);
            console.info(`${TAG}, all it result, ${JSON.stringify(allItemList)}`);
            // 统计用例执行结果
            const retResult = {total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0};
            // 标记用例执行结果
            Hypium.configWorkerItTestResult(retResult, allItemList);
            // 打印用例结果
            Hypium.printWorkerTestResult(abilityDelegator, allItemList);
            // 用例执行完成统计时间
            let endTime = await SysTestKit.getRealTime();
            const taskConsuming = endTime - startTime;
            const message =
                `\n${PrintTag.OHOS_REPORT_ALL_RESULT}: stream=Test run: runTimes: ${ret.total},total: ${retResult.total}, Failure: ${retResult.failure}, Error: ${retResult.error}, Pass: ${retResult.pass}, Ignore: ${retResult.ignore}` +
                    `\n${PrintTag.OHOS_REPORT_ALL_CODE}: ${retResult.failure > 0 || retResult.error > 0 ? -1 : 0}` +
                    `\n${PrintTag.OHOS_REPORT_ALL_STATUS}: taskconsuming=${taskConsuming > 0 ? taskConsuming : ret.duration}`;
            abilityDelegator.printSync(message);
            console.info(`${TAG}, [end] you worker test`);
            abilityDelegator.finishTest('you worker test finished!!!', 0, () => {});
        }).catch((e) => {
            console.info(`${TAG}, [end] error you worker test, ${JSON.stringify(e)}`);
            abilityDelegator.finishTest('you worker test error finished!!!', 0, () => {});
        }).finally(() => {
            console.info(`${TAG}, all promise finally end`);
        });
    }
    // 创建worker线程
    static createWorkerPromise(scriptURL, i, params) {
        console.info(`${TAG}, createWorkerPromiser, ${scriptURL}, ${i}`);
        const workerPromise = new Promise((resolve, reject) => {
            const workerInstance = new worker.ThreadWorker(scriptURL, {name: `worker_${i}`});
            console.info(`${TAG}, send data to worker`);
            // 发送数据到worker线程中
            workerInstance.postMessage(params);
            workerInstance.onmessage = function (e) {
                let currentThreadName = e.data?.currentThreadName;
                console.info(`${TAG}, receview data from ${currentThreadName}, ${JSON.stringify(e.data)}`);
                //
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
        for (const {total, failure, error, pass, ignore, duration, itItemList} of items) {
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
        // 遍历所有的用例结果统计最终结果
        for (const {currentThreadName, description, result} of itItemList) {
            let item = allItemList.find((it) => it.description === description);
            if (item) {
                let itResult = item.result;
                // 当在worker中出现一次failure就标记为failure, 出现一次error就标记为error, 所有线程都pass才标记为pass
                if (itResult === 0) {
                    item.result = result;
                    item.currentThreadName = currentThreadName;
                }
            } else {
                let it = {
                    description: description,
                    currentThreadName: currentThreadName,
                    result: result
                };
                allItemList.push(it);
            }
        }
    }
    static configWorkerItTestResult(retResult, allItemList) {
        console.info(`${TAG}, configWorkerItTestResult, ${JSON.stringify(allItemList)}`);
        for (const {currentThreadName, description, result} of allItemList) {
            console.info(`${TAG}, description, ${description}, result,${result}`);
            retResult.total ++;
            if (result === 0) {
                retResult.pass ++;
            } else if (result === -1) {
                retResult.error ++;
            } else if (result === -2) {
                retResult.failure ++;
            } else {
                retResult.ignore ++;
            }
        }
    }
    static printWorkerTestResult(abilityDelegator, allItemList) {
        console.info(`${TAG}, printWorkerTestResult, ${JSON.stringify(allItemList)}`);
        let index = 1;
        for (const {currentThreadName, description, result} of allItemList) {
            console.info(`${TAG}, description print, ${description}, result,${result}`);
            let itArray = description.split('#');
            let des;
            let itName;
            if (itArray.length > 1) {
                des = itArray[0];
                itName = itArray[1];
            } else if (itArray.length > 1) {
                des = itArray[0];
                itName = itArray[0];
            } else {
                des = 'undefined';
                itName = 'undefined';
            }

            let msg = `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: class=${des}`;
            msg += `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: test=${itName}`;
            msg += `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: current=${index}`;
            msg += `\n${PrintTag.OHOS_REPORT_WORKER_STATUS}: CODE=${result}`;
            abilityDelegator.printSync(msg);
            index ++;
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