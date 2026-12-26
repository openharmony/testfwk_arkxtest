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
import fs from '@ohos.file.fs';

import { Core } from './core';
import { TAG, PrintTag } from './Constant';
import DataDriver from './module/config/DataDriver';
import { ExpectExtend } from './module/assert/ExpectExtend';
import { OhReport } from './module/report/OhReport';
import { SysTestKit } from './module/kit/SysTestKit';
import {
  DataDriverAttr, DataDriverData, DataDriverSuite,
  TestcaseSummaryIF, ReportBufferEntryIF, WorkerResultIF,
  TestcaseRet, ItItemIF, SendData
} from './interface';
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
    if (item.tryGetElement('params') === undefined) {
      return {} as Record<string, AnyType>;
    }
    const paramsElement = item.getElement('params');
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
  // branches to serial / parallel entry points.
  //   - serial: all suites run in order on the main thread.
  //   - parallel: EAWorker child threads (suite-level) + in-thread
  //               Promise pool (it-level).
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
    if (executeMode === 'parallel') {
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
  // Parallel mode: suite-level EAWorker child threads + it-level Promise pool.
  // Framework auto-selects: suite-level → EAWorker, it-level → same-process
  // Promise.race pool. User only passes -s executeMode parallel.
  // ------------------------------------------------------------------
  static async hypiumParallelTest(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void,
    workerNum?: number
  ): Promise<void> {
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
    // workerNum: independent CLI param (-s workerNum N). Default = min(CPU cores, 8).
    if (configService.parallel.workerNum === null) {
      configService.parallel.workerNum = workerNum !== undefined ? workerNum : Hypium.detectCpuCount();
    }
    const wnRaw = configService.parallel.workerNum;
    const wn: number = wnRaw !== null ? wnRaw : 8;
    console.info(`${TAG} workerNum=${wn}`);
    // maxConcurrency: CLI param (-s maxConcurrency N), default 5.
    // Controls Promise pool size (it-level only).
    if (configService.parallel.maxConcurrency === null) {
      configService.parallel.maxConcurrency = 5;
    }

    // Register all suites on the main Core (for discovery + result syncing).
    testsuite();

    const ss = core.getDefaultService('suite');
    if (ss === null) {
      return;
    }
    const suiteService = ss as SuiteService;
    const allSuiteDescs = suiteService.getAllTopLevelSuiteDescs();
    const nonParallelizableDescs = suiteService.collectTopLevelNonParallelizableSuites(
      suiteService.rootSuite, configService);
    const parallelSuiteDescs = allSuiteDescs.filter((desc: string) => nonParallelizableDescs.indexOf(desc) === -1);
    console.info(`${TAG}, discovered ${allSuiteDescs.length} top-level suites, ` +
      `parallel=${parallelSuiteDescs.length}, nonParallelizable=${nonParallelizableDescs.length}`);

    if (allSuiteDescs.length === 0) {
      abilityDelegator.finishTest('your test finished!!!', 0, () => { });
      return;
    }

    await core.fireEvents('task', 'taskStart');

    const startTime = SysTestKit.getRealTime();

    // Preemptive Worker distribution: workers pull suites from a queue.
    const allResults: WorkerResultIF[] = [];
    if (parallelSuiteDescs.length > 0) {
      await Hypium.runPreemptiveWorkers(
        parallelSuiteDescs, wn, testsuite,
        abilityDelegator, abilityDelegatorArguments, allResults
      );
    }

    // Sync worker it-item results onto main-thread spec objects.
    Hypium.applyWorkerResultsToSuite(suiteService, allResults);

    // Replay buffered reports in order.
    await Hypium.replayBufferedReports(abilityDelegator, allResults);

    // Main thread runs non-parallelizable describes serially.
    if (nonParallelizableDescs.length > 0) {
      ohReport.setParallelMode(false);
      await suiteService.runSerialPhase(suiteService.rootSuite, core);
    }

    // Aggregate final summary.
    const finalSummary = Hypium.aggregateParallelSummary(allResults);
    if (nonParallelizableDescs.length > 0) {
      const origAssigned = configService.parallel.assignedSuites;
      const origExecuteMode = configService.parallel.executeMode;
      configService.parallel.assignedSuites = nonParallelizableDescs;
      configService.parallel.executeMode = 'parallel';
      const nonPSummary = suiteService.getSummary();
      configService.parallel.assignedSuites = origAssigned;
      configService.parallel.executeMode = origExecuteMode;
      finalSummary.total += nonPSummary.total;
      finalSummary.failure += nonPSummary.failure;
      finalSummary.error += nonPSummary.error;
      finalSummary.pass += nonPSummary.pass;
      finalSummary.ignore += nonPSummary.ignore;
      finalSummary.duration += nonPSummary.duration;
    }

    const endTime = SysTestKit.getRealTime();
    Hypium.printParallelFinalSummary(
      abilityDelegator, finalSummary, endTime - startTime
    );
  }

  // Preemptive Worker scheduling state — class-level to avoid nested functions.
  private static preemptQueue: string[] = [];
  private static preemptActive: number = 0;
  private static preemptOnComplete: () => void = () => {};
  private static preemptResults: WorkerResultIF[] = [];
  private static preemptTestsuite: (() => void) | null = null;
  private static preemptDelegator: abilityDelegatorRegistry.AbilityDelegator | null = null;
  private static preemptArgs: abilityDelegatorRegistry.AbilityDelegatorArgs | null = null;
  private static preemptWorkerDone: boolean[] = [];
  private static preemptPartialBuffer: ReportBufferEntryIF[][] = [];
  private static preemptWorkerSuite: string[] = [];

  static async runPreemptiveWorkers(
    suiteDescs: string[], workerNum: number, testsuite: () => void,
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    allResults: WorkerResultIF[]
  ): Promise<void> {
    Hypium.preemptQueue = [...suiteDescs];
    Hypium.preemptActive = 0;
    Hypium.preemptResults = allResults;
    Hypium.preemptTestsuite = testsuite;
    Hypium.preemptDelegator = abilityDelegator;
    Hypium.preemptArgs = abilityDelegatorArguments;
    const actual: number = Math.min(workerNum, suiteDescs.length);
    Hypium.preemptWorkerDone = [];
    for (let i = 0; i < actual; i++) {
      Hypium.preemptWorkerDone.push(false);
    }
    Hypium.preemptPartialBuffer = [];
    for (let i = 0; i < actual; i++) {
      Hypium.preemptPartialBuffer.push([]);
    }
    Hypium.preemptWorkerSuite = [];
    for (let i = 0; i < actual; i++) {
      Hypium.preemptWorkerSuite.push('');
    }
    return new Promise<void>((resolve: (v: void | PromiseLike<void>) => void) => {
      Hypium.preemptOnComplete = () => {
        resolve(undefined);
      };
      Hypium.spawnPreemptiveWorkers(workerNum, suiteDescs.length);
    });
  }

  private static preemptTryAssignNext(eaWorker: EAWorker, workerIdx: number): void {
    if (Hypium.preemptQueue.length > 0) {
      const desc = Hypium.preemptQueue.shift() as string;
      Hypium.preemptLaunchSuite(eaWorker, workerIdx, desc);
    } else {
      Hypium.markWorkerDone(workerIdx);
      try { eaWorker.quit(); } catch (e) { }
    }
  }

  // Idempotent: marks a worker as done and decrements preemptActive.
  // Prevents double-decrement when both cb and exception handler fire.
  private static markWorkerDone(workerIdx: number): void {
    const idx: int = workerIdx.toInt();
    if (Hypium.preemptWorkerDone[idx] !== true) {
      Hypium.preemptWorkerDone[idx] = true;
      Hypium.preemptActive--;
      console.info(`${TAG} preemptActive=${Hypium.preemptActive} (worker ${workerIdx} done)`);
      if (Hypium.preemptActive === 0) {
        Hypium.preemptOnComplete();
      }
    }
  }

  // Synthesize error result for a crashed worker's assigned suite.
  static synthCrashResult(workerIdx: number, workerName: string): void {
    const idx: int = workerIdx.toInt();
    const suiteDesc: string = Hypium.preemptWorkerSuite[idx];
    if (suiteDesc === '') {
      return;
    }
    Hypium.preemptWorkerSuite[idx] = '';
    hilog.error(domain, tag, `synthCrashResult: suite "${suiteDesc}" lost (worker ${workerName} crash)`);
    const sendData: WorkerResultIF = {
      currentThreadName: workerName,
      summary: {
        total: 0, failure: 0, error: 1,
        pass: 0, ignore: 0, duration: 0,
        itItemList: []
      },
      reportBuffer: [],
      assignedSuites: [suiteDesc]
    };
    Hypium.preemptResults.push(sendData);
  }

  private static preemptLaunchSuite(
    eaWorker: EAWorker, workerIdx: number, suiteDesc: string
  ): void {
    const idx: int = workerIdx.toInt();
    Hypium.preemptWorkerSuite[idx] = suiteDesc;
    const cb = (msg: concurrency.Message) => {
      const data = msg.getObject() as WorkerResultIF;
      if (data.isPartial === true) {
        for (const entry of data.reportBuffer) {
          Hypium.preemptPartialBuffer[idx].push(entry);
        }
        return;
      }
      Hypium.preemptWorkerSuite[idx] = '';
      const partials = Hypium.preemptPartialBuffer[idx];
      if (partials.length > 0) {
        const merged: ReportBufferEntryIF[] = [];
        for (const entry of partials) {
          merged.push(entry);
        }
        for (const entry of data.reportBuffer) {
          merged.push(entry);
        }
        data.reportBuffer = merged;
        Hypium.preemptPartialBuffer[idx] = [];
      }
      Hypium.preemptResults.push(data);
      Hypium.preemptTryAssignNext(eaWorker, workerIdx);
    };
    const msgHandler = new concurrency.MessageHandler(cb, eaWorker);
    const ts = Hypium.preemptTestsuite as (() => void);
    const dlg = Hypium.preemptDelegator as abilityDelegatorRegistry.AbilityDelegator;
    const args = Hypium.preemptArgs as abilityDelegatorRegistry.AbilityDelegatorArgs;
    eaWorker.postTask(() => {
      const wCore = new Core();
      wCore.msgHandle = msgHandler;
      Core.instance!.set(wCore);
      Hypium.hypiumParallelWorkerTest(dlg, args, ts, [suiteDesc]);
    });
  }

  // Spawns EAWorker instances and assigns first suites.
  static spawnPreemptiveWorkers(workerNum: number, suiteCount: number): void {
    const actual = Math.min(workerNum, suiteCount);
    for (let i = 0; i < actual; i++) {
      const eaWorker = new EAWorker(`parallel_${i}`);
      eaWorker.start();
      Hypium.preemptActive++;
      eaWorker.setUncaughtExceptionHandler((e: Error) => {
        hilog.error(domain, tag, 'EAWorker crash: ' + e.message);
        Hypium.synthCrashResult(i, `parallel_${i}`);
        Hypium.markWorkerDone(i);
      });
      Hypium.preemptTryAssignNext(eaWorker, i);
    }
  }

  // Per-EAWorker entry (runs inside postTask on the worker thread).
  // Sets up the worker's Core, forces executeMode='parallel' + assignedSuites so
  // testsuite() registers only the assigned suites, enables report buffering,
  // then core.execute() runs parallelRun (assigned suites only). it-level
  // concurrency uses the in-thread Promise pool.
  static hypiumParallelWorkerTest(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    testsuite: () => void,
    assignedSuites: string[]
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
      configService.parallel.assignedSuites = assignedSuites;
      configService.parallel.executeMode = 'parallel';
      // workerNum: independent CLI param (-s workerNum N), default 8.
      if (configService.parallel.workerNum === null) {
        configService.parallel.workerNum = 8;
      }
      // maxConcurrency: independent CLI param (-s maxConcurrency N), default 5 (Promise pool only).
      if (configService.parallel.maxConcurrency === null) {
        configService.parallel.maxConcurrency = 5;
      }
    }
    // Buffer reports in the worker; main thread replays them in order.
    ohReport.setParallelMode(true);

    testsuite();
    core.execute(abilityDelegator);
  }

  // Prints final summary and calls finishTest.
  static printParallelFinalSummary(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    summary: TestcaseSummaryIF, taskConsuming: number
  ): void {
    const hasFailure = summary.failure > 0 || summary.error > 0;
    const message =
      '\n' + `${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + summary.total +
      ', Failure: ' + summary.failure +
      ', Error: ' + summary.error +
      ', Pass: ' + summary.pass +
      ', Ignore: ' + summary.ignore +
      '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + (hasFailure ? -1 : 0) +
      '\n' + `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + taskConsuming + '\n';
    console.info(`${message}`);
    abilityDelegator.printSync(message);
    console.info(`${TAG}, [end] parallel test`);
    abilityDelegator.finishTest('your test finished!!!', 0, () => { });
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

  // Sum all worker summaries into one.
  static aggregateParallelSummary(allResults: WorkerResultIF[]): TestcaseSummaryIF {
    const summary: TestcaseSummaryIF = {
      total: 0,
      failure: 0,
      error: 0,
      pass: 0,
      ignore: 0,
      duration: 0,
      itItemList: []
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

  // Detect CPU core count from /sys/devices/system/cpu/present.
  // Returns min(CPU cores, 8); fallback 8 on any error.
  static detectCpuCount(): number {
    try {
      const content: string = fs.readTextSync(
        '/sys/devices/system/cpu/present'
      );
      const trimmed: string = content.trim();
      const dashIdx: number = trimmed.indexOf('-');
      let cpu: number = 0;
      if (dashIdx > 0) {
        const start: number = parseInt(trimmed.substring(0, dashIdx.toInt()), 10);
        const end: number = parseInt(trimmed.substring((dashIdx + 1).toInt()), 10);
        cpu = end - start + 1;
      } else {
        cpu = parseInt(trimmed, 10) + 1;
      }
      console.info(`${TAG} detectCpuCount: CPU cores=${cpu}`);
      if (cpu <= 0) {
        console.info(`${TAG} detectCpuCount: invalid, fallback=8`);
        return 8;
      }
      if (cpu > 8) {
        console.info(`${TAG} detectCpuCount: capped to 8`);
        return 8;
      }
      return cpu;
    } catch (e) {
      console.info(`${TAG} detectCpuCount: failed, fallback=8`);
      return 8;
    }
  }

  // ------------------------------------------------------------------
  // Legacy EAWorker path (historical feature, preserved for existing
  // callers that invoke Hypium.hypiumInitEAWorkers directly). Each
  // worker runs the FULL testsuite; results are merged by deduping the
  // itItemList by description. Independent of -s executeMode parallel
  // (which uses hypiumParallelTest / suite distribution).
  // ------------------------------------------------------------------
  static async hypiumInitEAWorkers(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs,
    workerNum: int,
    testsuite: () => void
  ): Promise<void> {
    const workerPromiseArray: Promise<TestcaseSummaryIF>[] = [];
    const startTime = SysTestKit.getRealTime();
    Core.getInstance();
    for (let i = 0; i < workerNum; i++) {
      const wp = Hypium.createEAWorkerPromise(
        i, testsuite, abilityDelegator, abilityDelegatorArguments
      );
      workerPromiseArray.push(wp);
    }
    const ret: TestcaseRet = {
      total: 0,
      failure: 0,
      error: 0,
      pass: 0,
      ignore: 0,
      duration: 0
    };
    try {
      const items: TestcaseSummaryIF[] =
        await Promise.all(workerPromiseArray);
      Hypium.processWorkerResults(
        abilityDelegator, ret, items, startTime
      );
    } catch (e) {
      console.info(`${TAG}, [end] error you worker test, ${e.message}`);
      abilityDelegator.finishTest(
        'you worker test error finished!!!', 0, () => { }
      );
    } finally {
      console.info(`${TAG}, all promise finally end`);
    }
  }

  static processWorkerResults(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    ret: TestcaseRet,
    items: TestcaseSummaryIF[],
    startTime: number
  ): void {
    const allItemList: ItItemIF[] = [];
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
    const endTime = SysTestKit.getRealTime();
    const taskConsuming = endTime - startTime;
    const message = Hypium.buildWorkerFinalMessage(
      ret, retResult, taskConsuming
    );
    abilityDelegator.printSync(message);
    console.info(`${TAG}, [end] you worker test`);
    abilityDelegator.finishTest(
      'you worker test finished!!!', 0, () => { }
    );
  }

  static buildWorkerFinalMessage(
    ret: TestcaseRet, retResult: TestcaseRet, taskConsuming: number
  ): string {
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

  static createEAWorkerPromise(
    i: int, testsuite: () => void,
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    abilityDelegatorArguments: abilityDelegatorRegistry.AbilityDelegatorArgs
  ): Promise<TestcaseSummaryIF> {
    const workerPromise: Promise<TestcaseSummaryIF> =
      new Promise<TestcaseSummaryIF>((resolve, reject) => {
        const eaWorker = new EAWorker(`EAWork_${i}`);
        eaWorker.start();
        const currentCB = (msg: concurrency.Message) => {
          const data = msg.getObject() as SendData;
          const threadName = data.currentThreadName;
          hilog.info(domain, tag, 'received data from ' + threadName);
          resolve(data.summary);
          eaWorker.quit();
        };
        const msgHandler = new concurrency.MessageHandler(currentCB, eaWorker);
        eaWorker.postTask(() => {
          const wCore = new Core();
          wCore.msgHandle = msgHandler;
          Core.instance!.set(wCore);
          hilog.info(domain, tag, 'Run test in Worker ' + eaWorker.getName());
          Hypium.hypiumSerialTest(
            abilityDelegator, abilityDelegatorArguments, testsuite
          );
        });
        eaWorker.setUncaughtExceptionHandler((e: Error) => {
          hilog.error(domain, tag, 'worker error: ' + e.message);
          reject(e);
          try {
            eaWorker.quit();
          } catch (quitError) {
            hilog.error(domain, tag, 'Failed to quit worker');
          }
        });
      });
    return workerPromise;
  }

  static handleWorkerTestResult(
    ret: TestcaseRet, allItemList: ItItemIF[],
    items: TestcaseSummaryIF[]
  ): void {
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

  static handleItResult(
    allItemList: ItItemIF[], itItemList: ItItemIF[]
  ): void {
    for (const itItem of itItemList) {
      const description = itItem.description;
      const result = itItem.result;
      const threadName = itItem.currentThreadName;
      const item = allItemList.find(
        (it: ItItemIF) => it.description === description
      );
      if (item) {
        if (item.result === 0 || (item.result !== 0 && result === 0)) {
          item.result = result;
          item.currentThreadName = threadName;
        }
      } else {
        const it: ItItemIF = {
          description: description,
          currentThreadName: threadName,
          result: result
        };
        allItemList.push(it);
      }
    }
  }

  static configWorkerItTestResult(
    retResult: TestcaseRet, allItemList: ItItemIF[]
  ): void {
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

  static printWorkerTestResult(
    abilityDelegator: abilityDelegatorRegistry.AbilityDelegator,
    allItemList: ItItemIF[]
  ): void {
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
