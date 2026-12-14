'use static';
/*
 * Copyright (c) 2025 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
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

import abilityDelegatorRegistry from '@ohos.app.ability.abilityDelegatorRegistry';

import { Core } from './core';
import { TAG, PrintTag } from './Constant';
import DataDriver from './module/config/DataDriver';
import { ExpectExtend } from './module/assert/ExpectExtend';
import { OhReport } from './module/report/OhReport';
import { SysTestKit } from './module/kit/SysTestKit';
import { DataDriverAttr, DataDriverData, DataDriverSuite, TestcaseSummaryIF, SendData, TestcaseRet, ItItemIF, ReportBufferEntryIF, WorkerResultIF } from './interface';
import { AnyType } from './module/types/common';
import { ConfigService } from './module/config/configService';
import hilog from '@ohos.hilog';
import { ExpectService } from './module/service/ExpectService';
import { SuiteService } from './module/service/SuiteService';
import { StaticSuite } from './module/service/StaticSuite';
import { StaticSpec } from './module/service/StaticSpec';

let domain: int = 0x0000;
let tag: string = 'testTag';

export class Hypium {
  public static context: Map<string, AnyType> = new Map<string, AnyType>();
  private static readonly MAX_PARSE_DEPTH = 20;
  private static readonly INITIAL_DEPTH = 1;

  static parseValue(value: jsonx.JsonElement, currentDepth: number): Array<Object | null | undefined> | Record<string, AnyType> | String | Double | Int | Boolean | null | undefined {
    if (currentDepth > Hypium.MAX_PARSE_DEPTH) {
      throw new Error('Maximum parsing depth exceeded. currentParseDepth is ' + currentDepth);
    }
    if (JSON.stringifyJsonElement(value) == 'null') {
      return null
    }
    if (value.tryAsString()) {
      return value.tryAsString()
    } else if (value.tryAsInteger()) {
      return value.tryAsInteger()
    } else if (value.tryAsDouble()) {
      return value.tryAsDouble()
    } else if (value.tryAsBoolean()) {
      return value.tryAsBoolean()
    } else if (value.tryAsArray()) {
      const valueArray = value.tryAsArray() as Array<jsonx.JsonElement>
      const parsedValue: Array<object | undefined | null> = []
      for (const val of valueArray) {
        // 数组元素保持同一层数
        parsedValue.push(Hypium.parseValue(val, currentDepth))
      }
      return parsedValue;
    } else {
      // 当时对象时，层数递增1位
      return Hypium.parseParams(value, currentDepth + 1)
    }
  }

  static parseParams(paramsItem: jsonx.JsonElement, currentDepth: number): Record<string, AnyType> {
    const it = paramsItem.$_iterator()
    const tempRecord: Record<string, AnyType> = {}
    while (true) {
      const v = it.next()
      if (v.done) {
        break
      }
      const key = v.value![0]
      const value = v.value![1]
      tempRecord[key] = Hypium.parseValue(value, currentDepth)
    }
    return tempRecord;
  }

  // Extracted from parseSuite: parses the "params" section.
  private static parseSuiteParams(item: jsonx.JsonElement): Record<string, AnyType> | Record<string, AnyType>[] {
    if (item.tryGetElement("params") === undefined) {
      return {};
    }
    const paramsElement = item.getElement("params");
    const paramsValue = paramsElement.tryAsArray();
    if (Array.isArray(paramsValue)) {
      const paramsArray: Record<string, AnyType>[] = [];
      for (const paramsItem of paramsValue as Array<jsonx.JsonElement>) {
        paramsArray.push(Hypium.parseParams(paramsItem, Hypium.INITIAL_DEPTH));
      }
      return paramsArray;
    }
    return Hypium.parseParams(paramsElement, Hypium.INITIAL_DEPTH);
  }

  static parseSuite(item: jsonx.JsonElement): DataDriverSuite {
    let describe: string[] | undefined = [];
    if (item.tryGetElement("describe") !== undefined) {
      for (const describeItem of item.getArray("describe")) {
        describe?.push(describeItem.asString());
      }
    } else { describe = undefined; }

    const params = Hypium.parseSuiteParams(item);

    let items: DataDriverSuite[] | undefined = [];
    if (item.tryGetElement("items") !== undefined) {
      for (const childItem of item.getArray("items")) {
        items?.push(Hypium.parseSuite(childItem));
      }
    } else { items = undefined; }

    let stress: Double | undefined = 1;
    if (item.tryGetElement("stress") !== undefined) {
      stress = item.getElement("stress").asDouble();
    }

    let it: string | undefined = " ";
    if (item.tryGetElement("it") !== undefined) {
      it = item.getElement("it").asString();
    } else {
      it = undefined;
    }

    return { describe, stress, it, params: params, items };
  }

  static setData(JsonData: string): void {
    const core = Core.getInstance();
    let jsonData = JSON.parseJsonElement(JsonData);
    let suitesValue: Array<jsonx.JsonElement> | undefined = [];
    if (jsonData.tryGetElement("suites") !== undefined) {
      suitesValue = jsonData.getArray("suites");
    } else {
      suitesValue = undefined;
      throw Error('suites is null');
    }
    const dataDriverSuite: DataDriverSuite[] = []
    for (const item of suitesValue) {
      const parseSuite = Hypium.parseSuite(item);
      dataDriverSuite.push(parseSuite);
    }
    const data: DataDriverData = {
      suites: dataDriverSuite
    }
    const dataDriver = new DataDriver({ data });
    if (core) {
      core.addService('dataDriver', dataDriver);
    } else {
      throw Error('core is not created');
    }
  }

  static registerAssert(customAssertion: Function): void {
    const core = Core.getInstance() as Core;
    const expectService = core.getDefaultService('expect');
    if (expectService) {
      const eService = expectService as ExpectService
      eService.addCustomMatchers(customAssertion);
    }
  }

  static unregisterAssert(customAssertion: Function): void {
    const core = Core.getInstance() as Core;
    const expectService = core.getDefaultService('expect');
    if (expectService && customAssertion.name) {
      const eService = expectService as ExpectService;
      eService.removeCustomMatchers(customAssertion.name);
    }
  }

  static setTimeConfig(systemTime: number): void {
    SysTestKit.systemTime = systemTime;
  }

  static set(key: string, value: AnyType): void {
    Hypium.context.set(key, value);
  }

  static get(key: string): AnyType | undefined {
    return Hypium.context.get(key);
  }

  // ------------------------------------------------------------------
  // Mode dispatcher: reads -s executeMode from the CLI parameters and
  // branches to serial / async / worker entry points.
  //   - serial: all suites run in order on the main thread (legacy).
  //   - async : main-thread Promise.race pool, no child threads.
  //   - worker: EAWorker child threads (suite-level) + in-thread
  //             Promise pool (it-level). No worker script files needed.
  // ------------------------------------------------------------------
  static hypiumTest(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void
  ): void {
    let executeMode: string = 'serial';
    if (abilityDelegatorArguments !== null) {
      const params = abilityDelegatorArguments.parameters;
      const mode = params['-s executeMode'];
      if (mode !== undefined && mode !== null) {
        executeMode = mode;
      }
    }
    console.info(`${TAG} hypiumTest: detected mode=${executeMode}`);
    if (executeMode === 'async') {
      Hypium.hypiumAsyncTest(abilityDelegator, abilityDelegatorArguments, testsuite);
      return;
    }
    if (executeMode === 'worker') {
      Hypium.hypiumParallelTest(abilityDelegator, abilityDelegatorArguments, testsuite);
      return;
    }
    Hypium.hypiumSerialTest(abilityDelegator, abilityDelegatorArguments, testsuite);
  }

  // ------------------------------------------------------------------
  // Serial mode (default): all suites run in order on the main thread.
  // ------------------------------------------------------------------
  static hypiumSerialTest(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void
  ): void {
    const core = Core.getInstance();
    const expectExtend = new ExpectExtend({
      id: 'extend',
    });
    const ohReport = new OhReport({
      delegator: abilityDelegator,
      abilityDelegatorArguments: abilityDelegatorArguments,
    });
    SysTestKit.delegator = abilityDelegator;
    if (core) {
      core.addService('expect', expectExtend);
      core.addService('report', ohReport);
      core.init();
      core.subscribeEvent('spec', ohReport);
      core.subscribeEvent('suite', ohReport);
      core.subscribeEvent('task', ohReport);
      const cService = core.getDefaultService('config');
      if (cService !== null && abilityDelegatorArguments !== null) {
        const configService = cService as ConfigService;
        const testParameters = configService.translateParams(abilityDelegatorArguments.parameters);
        console.info(`${TAG}parameters:${JSON.stringify(testParameters)}`);
        configService.setConfig(testParameters);
      }
      testsuite();
      core.execute(abilityDelegator);
    }
  }

  // ------------------------------------------------------------------
  // Async mode: main-thread Promise.race concurrency pool.
  // describe-level + it-level concurrency, no child threads.
  // ------------------------------------------------------------------
  static async hypiumAsyncTest(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void,
    maxConcurrency?: number
  ): Promise<void> {
    const mc: number = maxConcurrency !== undefined ? maxConcurrency : 8;
    const core = Core.getInstance();
    core.addService('expect', new ExpectExtend({ id: 'extend' }));
    const ohReport = new OhReport({
      delegator: abilityDelegator,
      abilityDelegatorArguments: abilityDelegatorArguments,
    });
    core.addService('report', ohReport);
    SysTestKit.delegator = abilityDelegator;
    core.init();
    core.subscribeEvent('spec', ohReport);
    core.subscribeEvent('suite', ohReport);
    core.subscribeEvent('task', ohReport);

    const cService = core.getDefaultService('config');
    if (cService !== null && abilityDelegatorArguments !== null) {
      const configService = cService as ConfigService;
      configService.setConfig(configService.translateParams(abilityDelegatorArguments.parameters));
      // Force async mode.
      configService.executeMode = 'async';
      if (configService.maxConcurrency === null) {
        configService.maxConcurrency = mc;
      }
    }

    // Register all suites (options.parallelizable takes effect here).
    testsuite();

    const ss = core.getDefaultService('suite');
    if (ss === null) {
      return;
    }
    const suiteService = ss as SuiteService;
    const rootSuite = suiteService.rootSuite;

    const asyncStartTime = SysTestKit.getRealTime();
    await core.fireEvents('task', 'taskStart');
    await rootSuite.asyncParallelRun(core);
    const asyncEndTime = SysTestKit.getRealTime();

    const summary = suiteService.getSummary();
    const hasFailure = summary.failure > 0 || summary.error > 0;
    const message =
      '\n' + `${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + summary.total +
      ', Failure: ' + summary.failure +
      ', Error: ' + summary.error +
      ', Pass: ' + summary.pass +
      ', Ignore: ' + summary.ignore +
      '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + (hasFailure ? -1 : 0) +
      '\n' + `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + (asyncEndTime - asyncStartTime) + '\n';
    console.info(`${message}`);
    abilityDelegator.printSync(message);

    console.info(`${TAG}, [end] async test`);
    abilityDelegator.finishTest('your test finished!!!', 0, () => { });
  }

  // ------------------------------------------------------------------
  // Worker mode: suite-level EAWorker child threads.
  // Each EAWorker runs an assigned subset of suites in its own thread via
  // postTask(closure). The closure captures testsuite/delegator/assignedSuites
  // directly, so no worker script files, no build-profile registration, and no
  // postMessage serialization of arguments are needed. Results flow back via
  // concurrency.MessageHandler. it-level concurrency runs within each thread
  // via the Promise.race pool (runConcurrentSpecs), so no nested sub-workers.
  // ------------------------------------------------------------------
  static async hypiumParallelTest(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void,
    workerNum?: number
  ): Promise<void> {
    let wn: number = workerNum !== undefined ? workerNum : 8;
    const core = Core.getInstance();
    core.addService('expect', new ExpectExtend({ id: 'extend' }));
    const ohReport = new OhReport({
      delegator: abilityDelegator,
      abilityDelegatorArguments: abilityDelegatorArguments,
    });
    SysTestKit.delegator = abilityDelegator;
    core.addService('report', ohReport);
    core.init();
    core.subscribeEvent('spec', ohReport);
    core.subscribeEvent('suite', ohReport);
    core.subscribeEvent('task', ohReport);
    const cService = core.getDefaultService('config');
    if (cService === null) {
      return;
    }
    const configService = cService as ConfigService;
    if (abilityDelegatorArguments !== null) {
      configService.setConfig(configService.translateParams(abilityDelegatorArguments.parameters));
    }
    if (configService.maxConcurrency === null) {
      configService.maxConcurrency = wn;
    }
    const maxConcVal = configService.maxConcurrency;
    if (maxConcVal !== null) {
      wn = maxConcVal;
    }
    configService.workerNum = wn;

    // Register all suites on the main Core (for discovery + result syncing).
    testsuite();

    const ss = core.getDefaultService('suite');
    if (ss === null) {
      return;
    }
    const suiteService = ss as SuiteService;
    const allSuiteDescs = suiteService.getAllTopLevelSuiteDescs();
    const nonParallelizableDescs = suiteService.collectTopLevelNonParallelizableSuites(suiteService.rootSuite, configService);
    const parallelSuiteDescs = allSuiteDescs.filter((desc: string) => nonParallelizableDescs.indexOf(desc) === -1);
    console.info(`${TAG}, discovered ${allSuiteDescs.length} top-level suites, parallel=${parallelSuiteDescs.length}, nonParallelizable=${nonParallelizableDescs.length}`);

    if (allSuiteDescs.length === 0) {
      abilityDelegator.finishTest('your test finished!!!', 0, () => { });
      return;
    }

    await core.fireEvents('task', 'taskStart');

    // beforeAll runs once on the main thread (EAWorker threads skip it).
    await Hypium.runBeforeAllOnMainThread(suiteService, parallelSuiteDescs);
    const startTime = SysTestKit.getRealTime();

    let suiteBatches: string[][] = new Array<string[]>();
    if (parallelSuiteDescs.length === 0) {
      suiteBatches = new Array<string[]>();
    } else if (parallelSuiteDescs.length === 1 || wn <= 1) {
      suiteBatches = [parallelSuiteDescs];
    } else {
      suiteBatches = Hypium.distributeSuites(parallelSuiteDescs, wn);
    }

    // Effective concurrency = number of EAWorkers that will actually run
    // (non-empty batches). This is passed to each worker so the it-level pool
    // size = floor(maxConcurrency / effectiveWorkerNum). Without this, passing
    // the raw wn (e.g. 8) when only 1 worker runs makes itPoolSize=1 and the
    // parallelizable its run sequentially.
    let effectiveWorkerNum: number = 0;
    for (const b of suiteBatches) {
      if (b.length > 0) {
        effectiveWorkerNum++;
      }
    }
    if (effectiveWorkerNum === 0 && parallelSuiteDescs.length > 0) {
      effectiveWorkerNum = 1;
    }
    configService.workerNum = effectiveWorkerNum;

    // suiteWorkerCount = actual number of concurrently-running suite-level EAWorkers.
    // Passed to each Worker so runConcurrentSpecsViaEAWorker can compute the per-suite
    // it-level sub-Worker budget as floor(maxConcurrency / suiteWorkerCount).
    const suiteWorkerCount = effectiveWorkerNum;
    console.info(`${TAG}, effectiveWorkerNum=${effectiveWorkerNum}, suiteWorkerCount=${suiteWorkerCount}`);

    // Spawn one EAWorker per non-empty batch.
    const wrappedPromises: Promise<WorkerResultIF | null>[] = new Array<Promise<WorkerResultIF | null>>();
    for (let i = 0; i < suiteBatches.length; i++) {
      const assigned = suiteBatches[i];
      let p: Promise<WorkerResultIF | null>;
      if (assigned.length === 0) {
        const emptySummary: TestcaseSummaryIF = {
          total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0, itItemList: new Array<ItItemIF>()
        };
        const emptyResult: WorkerResultIF = {
          currentThreadName: `worker_${i}`,
          summary: emptySummary,
          reportBuffer: new Array<ReportBufferEntryIF>(),
          assignedSuites: new Array<string>()
        } as WorkerResultIF;
        p = Promise.resolve(emptyResult).then((r: WorkerResultIF): WorkerResultIF | null => r);
      } else {
        p = Hypium.createParallelEAWorkerPromise(i, testsuite, abilityDelegator, abilityDelegatorArguments, assigned, effectiveWorkerNum, suiteWorkerCount)
          .then((r: WorkerResultIF): WorkerResultIF | null => r)
          .catch((): WorkerResultIF | null => null);
      }
      wrappedPromises.push(p);
    }

    const settledResults = await Promise.all(wrappedPromises);
    const allResults: WorkerResultIF[] = new Array<WorkerResultIF>();
    for (const r of settledResults) {
      if (r !== null) {
        allResults.push(r);
      }
    }

    // afterAll runs once on the main thread (EAWorker threads skip it).
    await Hypium.runAfterAllOnMainThread(suiteService, parallelSuiteDescs);

    // Sync worker it-item results onto main-thread spec objects.
    Hypium.applyWorkerResultsToSuite(suiteService, allResults);

    // Replay buffered reports in order.
    await Hypium.replayBufferedReports(abilityDelegator, allResults);

    // Main thread runs non-parallelizable describes serially.
    if (nonParallelizableDescs.length > 0) {
      ohReport.setParallelMode(false);
      await suiteService.runSerialPhase(suiteService.rootSuite, core);
    }

    // Aggregate final summary (worker results + non-parallelizable segment).
    const finalSummary = Hypium.aggregateParallelSummary(allResults);
    if (nonParallelizableDescs.length > 0) {
      const origAssigned = configService.assignedSuites;
      const origExecuteMode = configService.executeMode;
      configService.assignedSuites = nonParallelizableDescs;
      configService.executeMode = 'worker';
      const nonParallelizableSummary = suiteService.getSummary();
      configService.assignedSuites = origAssigned;
      configService.executeMode = origExecuteMode;
      finalSummary.total += nonParallelizableSummary.total;
      finalSummary.failure += nonParallelizableSummary.failure;
      finalSummary.error += nonParallelizableSummary.error;
      finalSummary.pass += nonParallelizableSummary.pass;
      finalSummary.ignore += nonParallelizableSummary.ignore;
      finalSummary.duration += nonParallelizableSummary.duration;
    }

    const endTime = SysTestKit.getRealTime();
    const taskConsuming = endTime - startTime;
    const hasFailure = finalSummary.failure > 0 || finalSummary.error > 0;
    const message =
      '\n' + `${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + finalSummary.total +
      ', Failure: ' + finalSummary.failure +
      ', Error: ' + finalSummary.error +
      ', Pass: ' + finalSummary.pass +
      ', Ignore: ' + finalSummary.ignore +
      '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + (hasFailure ? -1 : 0) +
      '\n' + `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + taskConsuming + '\n';
    console.info(`${message}`);
    abilityDelegator.printSync(message);

    console.info(`${TAG}, [end] parallel test`);
    abilityDelegator.finishTest('your test finished!!!', 0, () => { });
  }

  // Create a single suite-level EAWorker promise.
  // The postTask closure captures testsuite/delegator/assignedSuites directly,
  // so no serialization is needed. Results return via concurrency.MessageHandler.
  static createParallelEAWorkerPromise(
    workerIdx: number,
    testsuite: () => void,
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    assignedSuites: string[],
    workerNum: number,
    suiteWorkerCount: number
  ): Promise<WorkerResultIF> {
    return new Promise<WorkerResultIF>((resolve: (value: WorkerResultIF) => void, reject: (reason: Error) => void) => {
      const eaWorker = new EAWorker(`parallel_${workerIdx}`);
      eaWorker.start();
      console.info(`${TAG}, createEAWorkerPromise parallel_${workerIdx}, assigned=${JSON.stringify(assignedSuites)}`);

      const currentCB = (msg: concurrency.Message) => {
        const data = msg.getObject() as WorkerResultIF;
        try {
          eaWorker.quit();
        } catch (e) {
          hilog.error(domain, tag, 'EAWorker quit error: ' + (e as Error).message);
        }
        resolve(data);
      };
      const msgHandler = new concurrency.MessageHandler(currentCB, eaWorker);

      eaWorker.postTask(() => {
        // Worker thread: install a fresh thread-local Core carrying the message
        // handler, then run only the assigned suites.
        const wCore = new Core();
        wCore.msgHandle = msgHandler;
        Core.instance!.set(wCore);
        Hypium.hypiumParallelWorkerTestEA(abilityDelegator, abilityDelegatorArguments, testsuite, assignedSuites, workerNum, suiteWorkerCount);
      });

      eaWorker.setUncaughtExceptionHandler((e: Error) => {
        hilog.error(domain, tag, 'EAWorker uncaught error: ' + e.message);
        try {
          eaWorker.quit();
        } catch (quitErr) {
          hilog.error(domain, tag, 'EAWorker quit error: ' + (quitErr as Error).message);
        }
        reject(e);
      });
    });
  }

  // Per-EAWorker entry (runs inside postTask on the worker thread).
  // Sets up the worker's Core, forces executeMode='worker' + assignedSuites so
  // testsuite() registers only the assigned suites, enables report buffering,
  // then core.execute() runs parallelRun (assigned suites only). it-level
  // concurrency uses the in-thread Promise pool (itWorkerScriptUrl=null).
  static hypiumParallelWorkerTestEA(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void,
    assignedSuites: string[],
    workerNum: number,
    suiteWorkerCount: number
  ): void {
    const core = Core.getInstance();
    const expectExtend = new ExpectExtend({ id: 'extend' });
    const ohReport = new OhReport({
      delegator: abilityDelegator,
      abilityDelegatorArguments: abilityDelegatorArguments,
    });
    SysTestKit.delegator = abilityDelegator;
    core.addService('expect', expectExtend);
    core.init();
    // Register OhReport after init() (it overrides the default ReportService)
    // and manually init it so its suite/spec references are populated.
    core.addService('report', ohReport);
    ohReport.init(core);
    core.subscribeEvent('spec', ohReport);
    core.subscribeEvent('suite', ohReport);
    core.subscribeEvent('task', ohReport);

    const cService = core.getDefaultService('config');
    if (cService !== null && abilityDelegatorArguments !== null) {
      const configService = cService as ConfigService;
      const testParameters = configService.translateParams(abilityDelegatorArguments.parameters);
      configService.setConfig(testParameters);
      if (configService.timeout === '') {
        configService.timeout = '5000';
      }
      configService.assignedSuites = assignedSuites;
      configService.executeMode = 'worker';
      // No ThreadWorker sub-worker script; it-level concurrency falls back to
      // the in-thread Promise pool (runConcurrentSpecs).
      configService.itWorkerScriptUrl = null;
      // workerNum = effective number of concurrently-running EAWorkers (passed in
      // from the main thread). itPoolSize = floor(maxConcurrency / workerNum).
      configService.workerNum = workerNum;
      // Actual number of concurrently-running suite-level Workers (passed from main thread).
      // runConcurrentSpecsViaEAWorker uses this to compute per-suite sub-Worker budget
      // as floor(maxConcurrency / suiteWorkerCount).
      configService.suiteWorkerCount = suiteWorkerCount;
      // maxConcurrency: prefer CLI value; leave null so runConcurrentSpecs
      // defaults to 8 (do NOT default to workerNum, which may be 1).
    }
    // Buffer reports in the worker; main thread replays them in order.
    ohReport.setParallelMode(true);

    // Expose testsuite to StaticSuite.runConcurrentSpecsViaEAWorker so each
    // it-level sub-EAWorker can re-register testsuite() filtered to one spec.
    SysTestKit.testsuiteRef = testsuite;

    testsuite();
    core.execute(abilityDelegator);
  }

  // Round-robin distribute suite names into workerNum batches.
  static distributeSuites(allSuiteDescs: string[], workerNum: number): string[][] {
    const batches: string[][] = [];
    for (let i = 0; i < workerNum; i++) {
      batches.push(new Array<string>());
    }
    for (let idx = 0; idx < allSuiteDescs.length; idx++) {
      batches[(idx % workerNum).toInt()].push(allSuiteDescs[idx]);
    }
    return batches;
  }

  // Replay all workers' buffered reports to the delegator (skipping taskDone entries).
  static async replayBufferedReports(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    allResults: WorkerResultIF[]
  ): Promise<void> {
    for (const result of allResults) {
      const reportBuffer = result.reportBuffer;
      for (const entry of reportBuffer) {
        if (entry.type === 'taskDone') {
          continue;
        }
        for (const msg of entry.messages) {
          abilityDelegator.printSync(msg);
        }
      }
    }
  }

  // Write worker it-item results back onto main-thread spec objects.
  static applyWorkerResultsToSuite(suiteService: SuiteService, allResults: WorkerResultIF[]): void {
    const rootSuite = suiteService.rootSuite;
    for (const result of allResults) {
      const itItemList = result.summary.itItemList;
      for (const itInfo of itItemList) {
        const desc = itInfo.description;
        const hashIdx = desc.indexOf('#');
        if (hashIdx === -1) {
          continue;
        }
        const suiteDesc = desc.substring(0, hashIdx);
        const specDesc = desc.substring(hashIdx + 1);
        const suiteItem = Hypium.findSuiteByDesc(rootSuite, suiteDesc);
        if (suiteItem === null) {
          continue;
        }
        let specItem: StaticSpec | null = null;
        for (const sp of suiteItem.specs) {
          if (sp.description === specDesc) {
            specItem = sp;
            break;
          }
        }
        if (specItem === null) {
          continue;
        }
        const r = itInfo.result;
        if (r === -1) {
          specItem.error = new Error(`spec "${desc}" errored in worker`);
          specItem.fail = null;
          specItem.isSkip = false;
        } else if (r === -2) {
          specItem.fail = new Error(`spec "${desc}" failed in worker`);
          specItem.error = null;
          specItem.isSkip = false;
        } else if (r === 0) {
          specItem.pass = true;
          specItem.fail = null;
          specItem.error = null;
          specItem.isSkip = false;
        }
        specItem.setResult();
      }
    }
  }

  // Recursively find a suite by description.
  static findSuiteByDesc(rootSuite: StaticSuite, desc: string): StaticSuite | null {
    if (rootSuite.description === desc) {
      return rootSuite;
    }
    for (const child of rootSuite.childSuites) {
      const found = Hypium.findSuiteByDesc(child, desc);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }

  // Run beforeAll once on the main thread for the given parallel suites.
  static async runBeforeAllOnMainThread(suiteService: SuiteService, parallelSuiteDescs: string[]): Promise<void> {
    for (const suiteDesc of parallelSuiteDescs) {
      const suiteItem = Hypium.findSuiteByDesc(suiteService.rootSuite, suiteDesc);
      if (suiteItem === null) {
        continue;
      }
      if (suiteItem.beforeAll.size > 0) {
        try {
          await suiteItem.runAsyncHookFunc(suiteItem.beforeAll, 'beforeAll');
        } catch (error) {
          suiteItem.hookError = error as Error;
        }
      }
    }
  }

  // Run afterAll once on the main thread for the given parallel suites.
  static async runAfterAllOnMainThread(suiteService: SuiteService, parallelSuiteDescs: string[]): Promise<void> {
    for (const suiteDesc of parallelSuiteDescs) {
      const suiteItem = Hypium.findSuiteByDesc(suiteService.rootSuite, suiteDesc);
      if (suiteItem === null) {
        continue;
      }
      if (suiteItem.afterAll.size > 0) {
        try {
          await suiteItem.runAsyncHookFunc(suiteItem.afterAll, 'afterAll');
        } catch (error) {
          console.error(`${TAG} runAfterAllOnMainThread error: ${(error as Error).stack}`);
        }
      }
    }
  }

  // Sum all worker summaries into one.
  static aggregateParallelSummary(allResults: WorkerResultIF[]): TestcaseSummaryIF {
    const summary: TestcaseSummaryIF = {
      total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0, itItemList: new Array<ItItemIF>()
    };
    for (const result of allResults) {
      const s = result.summary;
      summary.total += s.total;
      summary.failure += s.failure;
      summary.error += s.error;
      summary.pass += s.pass;
      summary.ignore += s.ignore;
      summary.duration += s.duration;
    }
    return summary;
  }

  // ------------------------------------------------------------------
  // Legacy EAWorker path (historical feature, preserved for existing
  // callers that invoke Hypium.hypiumInitEAWorkers directly). Each worker
  // runs the FULL testsuite; results are merged by deduping the itItemList
  // by description. Independent of -s executeMode worker (which uses
  // hypiumParallelTest / suite distribution).
  // ------------------------------------------------------------------
  static async hypiumInitEAWorkers(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    workerNum: int,
    testsuite: () => void
  ): Promise<void> {
    let workerPromiseArray: Promise<TestcaseSummaryIF>[] = [];
    let startTime = SysTestKit.getRealTime();
    Core.getInstance();
    for (let i = 0; i < workerNum; i++) {
      const workerPromise: Promise<TestcaseSummaryIF> = Hypium.createEAWorkerPromise(i, testsuite, abilityDelegator,
        abilityDelegatorArguments) as Promise<TestcaseSummaryIF>;
      workerPromiseArray.push(workerPromise);
    }
    const ret: TestcaseRet = {
      total: 0,
      failure: 0,
      error: 0,
      pass: 0,
      ignore: 0,
      duration: 0
    };
    Promise.all(workerPromiseArray).then(async (items: Array<TestcaseSummaryIF>) => {
      let allItemList = new Array<ItItemIF>();
      Hypium.handleWorkerTestResult(ret, allItemList, items);
      const retResult: TestcaseRet = {
        total: 0,
        failure: 0,
        error: 0,
        pass: 0,
        ignore: 0,
        duration: 0
      };
      Hypium.configWorkerItTestResult(retResult, allItemList);
      Hypium.printWorkerTestResult(abilityDelegator, allItemList);
      let endTime = SysTestKit.getRealTime();
      const taskConsuming = endTime - startTime;
      const message =
        `\n${PrintTag.OHOS_REPORT_ALL_RESULT}: stream=Test run: runTimes: ${ret.total},total: ${retResult.total}, Failure: ${retResult.failure}, Error: ${retResult.error}, Pass: ${retResult.pass}, Ignore: ${retResult.ignore}` +
        `\n${PrintTag.OHOS_REPORT_ALL_CODE}: ${retResult.failure > 0 || retResult.error > 0 ? -1 : 0}` +
        `\n${PrintTag.OHOS_REPORT_ALL_STATUS}: taskconsuming=${taskConsuming > 0 ? taskConsuming : ret.duration}`;
      abilityDelegator.printSync(message);
      console.info(`${TAG}, [end] you worker test`);
      abilityDelegator.finishTest('you worker test finished!!!', 0, () => { });
    }).catch((e) => {
      console.info(`${TAG}, [end] error you worker test, ${e}`);
      abilityDelegator.finishTest('you worker test error finished!!!', 0, () => { });
    }).finally(() => {
      console.info(`${TAG}, all promise finally end`);
    });
  }

  static createEAWorkerPromise(i: int, testsuite: () => void, abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs): Promise<TestcaseSummaryIF> {
    const workerPromise: Promise<TestcaseSummaryIF> = new Promise<TestcaseSummaryIF>((resolve, reject) => {
      let worker = new EAWorker(`EAWork_${i}`);
      worker.start();
      const currentCB = (msg: concurrency.Message) => {
        let data = msg.getObject() as SendData;
        let currentThreadName = data.currentThreadName;
        hilog.info(domain, tag, 'receview data from ' + currentThreadName + " " + JSON.stringify(data))
        worker.quit();
        let flag: boolean = worker.isAlive();
        resolve(data.summary);
      }
      let msgHandler = new concurrency.MessageHandler(currentCB, worker);
      worker.postTask(() => {
        let core = new Core();
        core.msgHandle = msgHandler;
        Core.instance!.set(core);
        hilog.info(domain, tag, 'Run test in Worker ' + worker.getName())
        // Calls hypiumSerialTest (the original hypiumTest body) directly, bypassing
        // the executeMode dispatcher, so a -s executeMode worker setting on the args
        // does not make each legacy worker re-dispatch into hypiumParallelTest and
        // recurse / spawn nested EAWorkers indefinitely.
        Hypium.hypiumSerialTest(abilityDelegator, abilityDelegatorArguments, testsuite);
      })
      worker.setUncaughtExceptionHandler((e: Error) => {
        hilog.error(domain, tag, 'worker error: ' + JSON.stringify(e));
        try {
          worker.quit();
        } catch (quitError) {
          hilog.error(domain, tag, 'Failed to quit worker: ' + JSON.stringify(quitError));
        }
        reject(e);
      });
    });
    return workerPromise;
  }

  static handleWorkerTestResult(ret: TestcaseRet, allItemList: Array<ItItemIF>, items: Array<TestcaseSummaryIF>): void {
    for (const item of items) {
      ret.total += item.total;
      ret.failure += item.failure;
      ret.error += item.error;
      ret.pass += item.pass;
      ret.ignore += item.ignore;
      ret.duration += item.duration;
      Hypium.handleItResult(allItemList, item.itItemList);
    }
  }

  static handleItResult(allItemList: Array<ItItemIF>, itItemList: Array<ItItemIF>): void {
    for (const itItem of itItemList) {
      const description = itItem.description;
      const result = itItem.result;
      const currentThreadName = itItem.currentThreadName;
      const item = allItemList.find((it: ItItemIF) => (it.description === description));
      if (item) {
        if (item.result === 0 || (item.result !== 0 && result === 0)) {
          item.result = result;
          item.currentThreadName = currentThreadName;
        }
      } else {
        let it: ItItemIF = {
          description: description,
          currentThreadName: currentThreadName,
          result: result
        };
        allItemList.push(it);
      }
    }
  }

  static configWorkerItTestResult(retResult: TestcaseRet, allItemList: Array<ItItemIF>): void {
    for (const item of allItemList) {
      const description = item.description;
      const result = item.result;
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

  static printWorkerTestResult(abilityDelegator: abilityDelegatorRegistry.AbilityDelegator, allItemList: Array<ItItemIF>): void {
    let index = 1;
    for (const itemValue of allItemList) {
      const description = itemValue.description;
      const result = itemValue.result;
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
}
