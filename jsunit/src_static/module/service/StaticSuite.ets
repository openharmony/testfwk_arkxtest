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

import { StaticSpec } from './StaticSpec';
import { StaticServiceIF, WorkerResultIF } from '../../interface';
import { TAG } from '../../Constant';
import { Core } from '../../core';
import { AssertException } from './AssertException';
import { SkipError } from './SkipError';
import { ConfigService } from '../config/configService';
import { SpecService } from './SpecService';
import { SuiteService } from './SuiteService';
import { OhReport } from '../report/OhReport';
import { SysTestKit } from '../kit/SysTestKit';
import { ExpectExtend } from '../assert/ExpectExtend';
import abilityDelegatorRegistry from '@ohos.app.ability.abilityDelegatorRegistry';

let tempSuiteService: SuiteService = new SuiteService({ id: '' });

// Wrapper for Promise.race pool scheduling: ArkTS cannot attach a __settled flag
// to a Promise instance, so each launched promise is paired with a mutable entry.
class PoolEntry {
  public promise: Promise<void> = Promise.resolve();
  public settled: boolean = false;
}

class StaticSuite {
  public description: string;
  public specs: StaticSpec[];
  public childSuites: StaticSuite[];
  public beforeItSpecified: Map<string | string[], (() => void) | (() => Promise<void>)>;
  public afterItSpecified: Map<string | string[], (() => void) | (() => Promise<void>)>;
  public duration: int;
  public beforeAll: Set<(() => void) | (() => Promise<void>)>;
  public afterAll: Set<(() => void) | (() => Promise<void>)>;
  public beforeEach: Set<(() => void) | (() => Promise<void>)>;
  public beforeEachIt: Set<(() => void) | (() => Promise<void>)>;
  public afterEach: Set<(() => void) | (() => Promise<void>)>;
  public afterEachIt: Set<(() => void) | (() => Promise<void>)>;
  public hookError: Error | null;
  public isSkip: boolean;
  public skipReason: string;
  public isPromiseError: boolean;
  public isParallelizable: boolean;
  constructor(attrs: StaticServiceIF) {
    this.description = attrs.description;
    this.childSuites = [];
    this.specs = [];
    this.beforeAll = new Set<(() => void) | (() => Promise<void>)>();
    this.afterAll = new Set<(() => void) | (() => Promise<void>)>();
    this.beforeEach = new Set<(() => void) | (() => Promise<void>)>();
    this.beforeEachIt = new Set<(() => void) | (() => Promise<void>)>();
    this.afterEach = new Set<(() => void) | (() => Promise<void>)>();
    this.afterEachIt = new Set<(() => void) | (() => Promise<void>)>();
    this.beforeItSpecified = new Map<string | string[], (() => void) | (() => Promise<void>)>();
    this.afterItSpecified = new Map<string | string[], (() => void) | (() => Promise<void>)>();
    this.duration = 0;
    this.hookError = null;
    this.isSkip = false;
    this.skipReason = '';
    this.isPromiseError = false;
    this.isParallelizable = true;
  }

  pushSpec(spec: StaticSpec): void {
    this.specs.push(spec);
  }

  removeSpec(desc: string): void {
    this.specs = this.specs.filter((item: StaticSpec) => {
      return item.description !== desc;
    });
  }

  getSpecsNum(): int {
    return this.specs.length;
  }

  isRun(coreContext: Core): boolean {
    const configService = coreContext.getDefaultService('config');
    const specService = coreContext.getDefaultService('spec');
    if (configService !== null && specService !== null) {
      const cService = configService as ConfigService;
      const sService = specService as SpecService;
      const breakOnError: boolean = cService.isBreakOnError();
      const isError: boolean = sService.getStatus();
      return breakOnError && isError;
    }
    return false;
  }

  async runBeforeItSpecified(
    beforeItSpecified: Map<string | string[], (() => void) | (() => Promise<void>)>,
    specItem: StaticSpec
  ): Promise<void> {
    try {
      for (const itNames of beforeItSpecified.keys()) {
        let flag = false;
        if (typeof itNames === 'string' && (itNames as string) === specItem.description) {
          flag = true;
        } else if (Array.isArray(itNames)) {
          const itNamesArr = itNames as string[];
          for (const name of itNamesArr) {
            if (name === specItem.description) {
              flag = true;
              break;
            }
          }
        }
        if (flag) {
          const hookFunc = beforeItSpecified.get(itNames);
          if (hookFunc) {
            await (hookFunc as () => Promise<void>)();
          }
          break;
        }
      }
    } catch (err) {
      console.error(`${TAG}${(err as Error).stack}`);
    }
  }

  async runAfterItSpecified(
    afterItSpecified: Map<string | string[], (() => void) | (() => Promise<void>)>,
    specItem: StaticSpec
  ): Promise<void> {
    try {
      for (const itNames of afterItSpecified.keys()) {
        let flag = false;
        if (typeof itNames === 'string' && (itNames as string) === specItem.description) {
          flag = true;
        } else if (Array.isArray(itNames)) {
          const itNamesArr = itNames as string[];
          for (const name of itNamesArr) {
            if (name === specItem.description) {
              flag = true;
              break;
            }
          }
        }
        if (flag) {
          const hookFunc = afterItSpecified.get(itNames);
          if (hookFunc) {
            await (hookFunc as () => Promise<void>)();
          }
          break;
        }
      }
    } catch (err) {
      console.error(`${TAG}${(err as Error).stack}`);

    }
  }

  // Run all hooks in a Set sequentially, appending context to the error message.
  async runAsyncHookFunc(hooks: Set<(() => void) | (() => Promise<void>)>, hookName: string): Promise<void> {
    for (const hookItem of hooks) {
      try {
        await (hookItem as () => Promise<void>)();
      } catch (error) {
        if (error) {
          const err = error as Error;
          err.message += `, error in ${hookName} function`;
          throw err;
        }
      }
    }
  }

  // Classify and record a spec execution error onto the spec object.
  async handleSpecError(specItem: StaticSpec, e: Error, coreContext: Core): Promise<void> {
    const specService = coreContext.getDefaultService('spec');
    console.error(`${TAG}stack:${e.stack}`);
    console.error(`${TAG}stack end`);
    if (e instanceof AssertException) {
      specItem.fail = e;
    } else if (e instanceof SkipError) {
      specItem.isSkip = true;
      specItem.skipReason = e.message;
    } else {
      specItem.error = e;
    }
    if (specService !== null) {
      (specService as SpecService).setStatus(true);
    }
  }

  // Run afterItSpecified + afterEach + afterEachIt with per-hook error isolation.
  async runAfterHooks(specItem: StaticSpec): Promise<void> {
    try {
      await this.runAfterItSpecified(this.afterItSpecified, specItem);
    } catch (e) {
      if (e) {
        const err = e as Error;
        err.message += `, error in afterItSpecified function`;
        specItem.hookError.push(err);
        console.error(`${TAG}stack:${err.stack}`);
      }
    }
    for (const hookItem of this.afterEach) {
      try {
        await (hookItem as () => Promise<void>)();
      } catch (error) {
        if (error) {
          const err = error as Error;
          err.message += `, error in afterEach function`;
          specItem.hookError.push(err);
          console.error(`${TAG}stack:${err.stack}`);
        }
      }
    }
    for (const hookItem of this.afterEachIt) {
      try {
        await (hookItem as () => Promise<void>)();
      } catch (error) {
        if (error) {
          const err = error as Error;
          err.message += `, error in afterEachIt function`;
          specItem.hookError.push(err);
          console.error(`${TAG}stack:${err.stack}`);
        }
      }
    }
  }

  private async runSerialSpecSegment(
    serialSpecs: StaticSpec[],
    coreContext: Core,
    specService: SpecService,
    suiteService: SuiteService,
    isAsyncConcurrent: boolean
  ): Promise<void> {
    for (let specItem of serialSpecs) {
      if (specItem) {
        specService.setCurrentRunningSpec(specItem);
        suiteService.setCurrentRunningSuite(this);
        suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');

        let isBreakOnError = this.isRun(coreContext);
        if (isBreakOnError) {
          console.info('break description :' + this.description);
          break;
        }
        await coreContext.fireEvents('spec', 'specStart');
        try {
          specService.setCurrentRunningSpec(specItem);
          await this.runBeforeItSpecified(this.beforeItSpecified, specItem);
          specService.setCurrentRunningSpec(specItem);
          await this.runAsyncHookFunc(this.beforeEachIt, 'beforeEachIt');
          specService.setCurrentRunningSpec(specItem);
          await this.runAsyncHookFunc(this.beforeEach, 'beforeEach');
          specService.setCurrentRunningSpec(specItem);
          await specItem.asyncRun(coreContext);
        } catch (err) {
          await this.handleSpecError(specItem, err as Error, coreContext);
        } finally {
          specService.setCurrentRunningSpec(specItem);
          await this.runAfterHooks(specItem);
        }
        specItem.setResult();
        specService.setCurrentRunningSpec(specItem);
        suiteService.setCurrentRunningSuite(this);
        suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
        await coreContext.fireEvents('spec', 'specDone');
        if (!isAsyncConcurrent) {
          specService.setCurrentRunningSpec(null);
        }
      }
    }
  }

  async asyncRunSpecs(coreContext: Core): Promise<void> {
    const cService = coreContext.getDefaultService('config');
    const sService = coreContext.getDefaultService('spec');
    const suiteSvc = coreContext.getDefaultService('suite');
    if (cService === null || sService === null || suiteSvc === null) {
      return;
    }
    const configService = cService as ConfigService;
    const specService = sService as SpecService;
    const suiteService = suiteSvc as SuiteService;
    const enableItConcurrency = (configService.executeMode === 'async' || configService.executeMode === 'worker');
    const isAsyncConcurrent = configService.executeMode === 'async';

    // Group specs: concurrent (parallelizable suite + parallelizable spec) vs serial.
    const serialSpecs: StaticSpec[] = [];
    const concurrentSpecs: StaticSpec[] = [];
    for (const specItem of this.specs) {
      if (enableItConcurrency && this.isParallelizable !== false && specItem.isParallelizable !== false) {
        concurrentSpecs.push(specItem);
      } else {
        serialSpecs.push(specItem);
      }
    }

    if (configService.isRandom()) {
      this.specs.sort((a: StaticSpec, b: StaticSpec) => {
        return Math.random() > 0.5 ? -1 : 1;
      });
    }

    // 1. Concurrent segment first.
    if (concurrentSpecs.length > 0) {
      if (configService.executeMode === 'worker') {
        await this.runConcurrentSpecsViaEAWorker(concurrentSpecs, coreContext);
      } else {
        await this.runConcurrentSpecs(concurrentSpecs, coreContext);
      }
    }

    // 2. Serial segment after.
    await this.runSerialSpecSegment(serialSpecs, coreContext, specService, suiteService, isAsyncConcurrent);
  }

  // It-level concurrency pool: executes concurrent specs via a Promise.race pool
  // with size = floor(maxConcurrency / suiteLevelConcurrency). Each spec runs the
  // FULL hook chain. currentRunningSpec is re-bound before each await boundary.
  // Extracted from runConcurrentSpecs: computes it-level pool size.
  private computeItPoolSize(configService: ConfigService): number {
    const workerNumVal = configService.workerNum;
    const parallelCountVal = configService.parallelSuitesCount;
    const maxConcVal = configService.maxConcurrency;
    let suiteLevelConcurrency: number = 1;
    if (configService.executeMode === 'worker') {
      if (workerNumVal !== null) {
        suiteLevelConcurrency = workerNumVal;
      }
    } else {
      if (parallelCountVal !== null) {
        suiteLevelConcurrency = parallelCountVal;
      }
    }
    let globalMaxConcurrency: number = 8;
    if (maxConcVal !== null) {
      globalMaxConcurrency = maxConcVal;
    }
    return Math.max(1, Math.floor(globalMaxConcurrency / suiteLevelConcurrency));
  }

  // Extracted from runConcurrentSpecs: runs one spec with full hook chain.
  private async runOneConcurrentSpec(
    specItem: StaticSpec,
    coreContext: Core,
    specService: SpecService,
    suiteService: SuiteService
  ): Promise<void> {
    let breakOnError = this.isRun(coreContext);
    if (breakOnError) {
      return;
    }
    specService.setCurrentRunningSpec(specItem);
    suiteService.setCurrentRunningSuite(this);
    suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
    await coreContext.fireEvents('spec', 'specStart');
    try {
      specService.setCurrentRunningSpec(specItem);
      await this.runBeforeItSpecified(this.beforeItSpecified, specItem);
      specService.setCurrentRunningSpec(specItem);
      await this.runAsyncHookFunc(this.beforeEachIt, 'beforeEachIt');
      specService.setCurrentRunningSpec(specItem);
      await this.runAsyncHookFunc(this.beforeEach, 'beforeEach');
      specService.setCurrentRunningSpec(specItem);
      await specItem.asyncRun(coreContext);
    } catch (e) {
      await this.handleSpecError(specItem, e as Error, coreContext);
    } finally {
      specService.setCurrentRunningSpec(specItem);
      await this.runAfterHooks(specItem);
    }
    specItem.setResult();
    specService.setCurrentRunningSpec(specItem);
    suiteService.setCurrentRunningSuite(this);
    suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
    await coreContext.fireEvents('spec', 'specDone');
  }

  async runConcurrentSpecs(concurrentSpecs: StaticSpec[], coreContext: Core): Promise<void> {
    const cService = coreContext.getDefaultService('config');
    const sService = coreContext.getDefaultService('spec');
    const suiteSvc = coreContext.getDefaultService('suite');
    if (cService === null || sService === null || suiteSvc === null) {
      return;
    }
    const configService = cService as ConfigService;
    const specService = sService as SpecService;
    const suiteService = suiteSvc as SuiteService;
    const itPoolSize = this.computeItPoolSize(configService);

    let index = 0;
    let running: PoolEntry[] = [];
    const total = concurrentSpecs.length;
    while (index < total || running.length > 0) {
      while (running.length < itPoolSize && index < total) {
        const entry = new PoolEntry();
        entry.promise = this.runOneConcurrentSpec(concurrentSpecs[index], coreContext, specService, suiteService)
          .then(() => { entry.settled = true; })
          .catch(() => { entry.settled = true; });
        index++;
        running.push(entry);
      }
      if (running.length > 0) {
        const promises = running.map((e: PoolEntry) => e.promise);
        await Promise.race(promises);
        running = running.filter((e: PoolEntry) => !e.settled);
      }
    }
  }

  // It-level concurrency via sub-EAWorker threads (worker mode only).
  // Each parallelizable spec runs in its own sub-EAWorker with
  // assignedSuites=[this.description] + assignedSpecs=[specItem.description].
  // The sub-EAWorker re-runs testsuite() (double-filtered to one spec) in
  // serial mode (executeMode='serial' to avoid recursion) with the full hook
  // chain. Results return via concurrency.MessageHandler; the parent merges
  // the sub-worker's reportBuffer into its own for main-thread replay.
  // Extracted from runConcurrentSpecsViaEAWorker: creates and runs a single sub-EAWorker for one spec.
  private runOneSpecViaEAWorker(
    specItem: StaticSpec,
    idx: number,
    coreContext: Core,
    specService: SpecService,
    ohReport: OhReport,
    ts: () => void,
    dlg: abilityDelegatorRegistry.AbilityDelegator,
    args: abilityDelegatorRegistry.AbilityDelegatorArgs,
    suiteDesc: string
  ): Promise<void> {
    return new Promise<void>((resolve: (value: PromiseLike<void>) => void, reject: (e: Error) => void) => {
      const subWorker = new EAWorker(`parallel_it_${idx}_${specItem.description}`);
      subWorker.start();
      const currentCB = (msg: concurrency.Message) => {
        const data = msg.getObject() as WorkerResultIF;
        const summary = data.summary;
        if (summary.failure > 0) {
          specItem.fail = new Error(`spec "${specItem.description}" failed in sub-EAWorker`);
        } else if (summary.error > 0) {
          specItem.error = new Error(`spec "${specItem.description}" errored in sub-EAWorker`);
        } else if (summary.ignore > 0) {
          specItem.isSkip = true;
          specItem.skipReason = `skipped in sub-EAWorker`;
        }
        if ((summary.failure > 0 || summary.error > 0) && specService !== null) {
          specService.setStatus(true);
        }
        if (summary.duration > 0) {
          specItem.duration = summary.duration;
          this.duration = this.duration + summary.duration;
        }
        specItem.setResult();
        const subReportBuffer = data.reportBuffer;
        if (ohReport.isParallelWorker && subReportBuffer.length > 0) {
          for (const entry of subReportBuffer) {
            ohReport.reportBuffer.push(entry);
          }
        }
        try { subWorker.quit(); } catch (e) { }
        resolve(Promise.resolve());
      };
      const msgHandler = new concurrency.MessageHandler(currentCB, subWorker);
      this.setupSubWorkerPostTask(subWorker, msgHandler, specItem, dlg, args, ts, suiteDesc);
      subWorker.setUncaughtExceptionHandler((e: Error) => {
        specItem.error = e;
        if (specService !== null) {
          specService.setStatus(true);
        }
        specItem.setResult();
        try { subWorker.quit(); } catch (err) { }
        reject(e);
      });
    });
  }

  // Extracted from runOneSpecViaEAWorker: sets up the sub-EAWorker postTask closure.
  private setupSubWorkerPostTask(
    subWorker: EAWorker,
    msgHandler: concurrency.MessageHandler,
    specItem: StaticSpec,
    dlg: abilityDelegatorRegistry.AbilityDelegator,
    args: abilityDelegatorRegistry.AbilityDelegatorArgs,
    ts: () => void,
    suiteDesc: string
  ): void {
    subWorker.postTask(() => {
      const wCore = new Core();
      wCore.msgHandle = msgHandler;
      Core.instance!.set(wCore);
      const core = Core.getInstance();
      const expectExtend = new ExpectExtend({ id: 'extend' });
      const subOhReport = new OhReport({ delegator: dlg, abilityDelegatorArguments: args });
      SysTestKit.delegator = dlg;
      SysTestKit.testsuiteRef = ts;
      core.addService('expect', expectExtend);
      core.init();
      core.addService('report', subOhReport);
      subOhReport.init(core);
      core.subscribeEvent('spec', subOhReport);
      core.subscribeEvent('suite', subOhReport);
      core.subscribeEvent('task', subOhReport);
      const cs = core.getDefaultService('config');
      if (cs !== null) {
        const conf = cs as ConfigService;
        conf.setConfig(conf.translateParams(args.parameters));
        if (conf.timeout === '') {
          conf.timeout = '5000';
        }
        conf.assignedSuites = [suiteDesc];
        conf.assignedSpecs = [specItem.description];
        conf.executeMode = 'serial';
        conf.itWorkerScriptUrl = null;
      }
      subOhReport.setParallelMode(true);
      ts();
      core.execute(dlg);
    });
  }

  // Extracted from runConcurrentSpecsViaEAWorker: computes itWorkerBudget.
  private computeItWorkerBudget(configService: ConfigService): number {
    const workerNumVal = configService.workerNum;
    const maxConcVal = configService.maxConcurrency;
    const suiteLevelConcurrency: number = workerNumVal !== null ? workerNumVal : 1;
    const globalMaxConcurrency: number = maxConcVal !== null ? maxConcVal : 8;
    const suiteWorkerCountVal = configService.suiteWorkerCount;
    const suiteWorkerCount: number = suiteWorkerCountVal !== null ? suiteWorkerCountVal : 1;
    if (suiteWorkerCount > 1) {
      return Math.max(1, Math.floor(globalMaxConcurrency / suiteWorkerCount));
    }
    const suiteSlotsHeld: number = this.isParallelizable ? suiteLevelConcurrency : 1;
    return Math.max(1, globalMaxConcurrency - suiteSlotsHeld + 1);
  }

  // Extracted from runConcurrentSpecsViaEAWorker: Promise.race pool scheduling.
  private async eaWorkerPoolSchedule(
    concurrentSpecs: StaticSpec[],
    itWorkerBudget: number,
    coreContext: Core,
    specService: SpecService,
    rep: OhReport,
    ts: () => void,
    dlg: abilityDelegatorRegistry.AbilityDelegator,
    args: abilityDelegatorRegistry.AbilityDelegatorArgs,
    suiteDesc: string
  ): Promise<void> {
    let index = 0;
    let running: PoolEntry[] = [];
    const total = concurrentSpecs.length;
    while (index < total || running.length > 0) {
      while (running.length < itWorkerBudget && index < total) {
        const entry = new PoolEntry();
        const idx = index;
        entry.promise = this.runOneSpecViaEAWorker(
          concurrentSpecs[idx], idx, coreContext, specService, rep, ts, dlg, args, suiteDesc
        )
          .then(() => { entry.settled = true; })
          .catch(() => { entry.settled = true; });
        index++;
        running.push(entry);
      }
      if (running.length > 0) {
        const promises = running.map((e: PoolEntry) => e.promise);
        await Promise.race(promises);
        running = running.filter((e: PoolEntry) => !e.settled);
      }
    }
  }

  async runConcurrentSpecsViaEAWorker(concurrentSpecs: StaticSpec[], coreContext: Core): Promise<void> {
    const cService = coreContext.getDefaultService('config');
    if (cService === null) {
      return;
    }
    const configService = cService as ConfigService;
    const specService = coreContext.getDefaultService('spec') as SpecService;
    const reportMap = coreContext.getServices('report');
    let ohReport: OhReport | null = null;
    if (reportMap !== undefined) {
      const r = reportMap.get('report');
      if (r !== undefined) {
        ohReport = r as OhReport;
      }
    }
    const itWorkerBudget = this.computeItWorkerBudget(configService);
    console.info(`${TAG} runConcurrentSpecsViaEAWorker: suite="${this.description}", ` +
      `concurrentSpecs=${concurrentSpecs.length}, itWorkerBudget=${itWorkerBudget}`);

    const testsuiteRef = SysTestKit.testsuiteRef;
    const delegatorRef = SysTestKit.delegator;
    const argsRef = ohReport !== null ? ohReport.abilityDelegatorArguments : null;
    const suiteDesc = this.description;
    if (testsuiteRef === null || delegatorRef === null || argsRef === null || ohReport === null) {
      await this.runConcurrentSpecs(concurrentSpecs, coreContext);
      return;
    }
    await this.eaWorkerPoolSchedule(
      concurrentSpecs, itWorkerBudget, coreContext, specService,
      ohReport!, testsuiteRef!, delegatorRef!, argsRef!, suiteDesc
    );
  }

  async asyncRunChildSuites(coreContext: Core): Promise<void> {
    for (let i = 0; i < this.childSuites.length; i++) {
      let beforeEachIt = new Set<(() => void) | (() => Promise<void>)>();
      for (const hookItem of this.beforeEachIt) {
        beforeEachIt.add(hookItem)
      }
      for (const hookItem of this.childSuites[i].beforeEachIt) {
        beforeEachIt.add(hookItem)
      }
      this.childSuites[i].beforeEachIt = beforeEachIt;
      for (const hookItem of this.afterEachIt) {
        this.childSuites[i].afterEachIt.add(hookItem)
      }

      const isBreakOnError = this.isRun(coreContext);
      if (isBreakOnError) {
        console.info(`${TAG}break description : ${this.description}`);
        break;
      }
      await this.childSuites[i].asyncRun(coreContext);
    }
  }

  async asyncRun(coreContext: Core): Promise<void> {
    const sService = coreContext.getDefaultService('suite');
    const spService = coreContext.getDefaultService('spec');
    if (sService === null || spService === null) {
      return;
    }
    const suiteService = sService as SuiteService;
    const specService = spService as SpecService;

    suiteService.setCurrentRunningSuite(this);
    suiteService.suitesStack.push(this);
    const hasContent = this.specs.length > 0 || this.childSuites.length > 0;
    if (this.description !== '' && hasContent) {
      suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
      await coreContext.fireEvents('suite', 'suiteStart');
    }

    const isWorkerThread = coreContext.msgHandle !== null;
    await this.runSuiteHooks(coreContext, specService, suiteService, isWorkerThread);

    if (this.description !== '' && hasContent) {
      suiteService.setCurrentRunningSuite(this);
      suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
      await coreContext.fireEvents('suite', 'suiteDone');
      const popped = suiteService.suitesStack.pop();
      if (popped) {
        const curSuite = popped as StaticSuite;
        suiteService.setCurrentRunningSuite(curSuite);
        suiteService.suitesStack.push(curSuite);
      }
    }
  }

  // Extracted from asyncRun: runs beforeAll, specs, childSuites, afterAll.
  private async runSuiteHooks(
    coreContext: Core,
    specService: SpecService,
    suiteService: SuiteService,
    isWorkerThread: boolean
  ): Promise<void> {
    if (!isWorkerThread) {
      try {
        await this.runAsyncHookFunc(this.beforeAll, 'beforeAll');
      } catch (error) {
        if (error) {
          console.error(`${TAG}${(error as Error).stack}`);
          this.hookError = error as Error;
        }
      }
    }
    if (this.hookError !== null) {
      specService.setStatus(true);
      await suiteService.setSuiteResults(this, this.hookError as Error, coreContext);
    }
    if (this.specs.length > 0 && this.hookError === null) {
      await this.asyncRunSpecs(coreContext);
    }
    if (this.childSuites.length > 0 && this.hookError === null) {
      await this.asyncRunChildSuites(coreContext);
    }
    if (!isWorkerThread) {
      try {
        await this.runAsyncHookFunc(this.afterAll, 'afterAll');
      } catch (error) {
        if (error) {
          console.error(`${TAG}${(error as Error).stack}`);
          this.hookError = error as Error;
          specService.setStatus(true);
        }
      }
    }
  }

  // Worker parallel mode: execute only suites assigned to current worker, in order.
  async parallelRun(coreContext: Core): Promise<void> {
    const cService = coreContext.getDefaultService('config');
    const spService = coreContext.getDefaultService('spec');
    if (cService === null || spService === null) {
      return;
    }
    const configService = cService as ConfigService;
    const specService = spService as SpecService;
    const rawAssigned = configService.assignedSuites;
    const assignedSuites: string[] = rawAssigned !== null ? rawAssigned : [];

    const filteredSuites = this.childSuites.filter((suite: StaticSuite) => {
      return assignedSuites.indexOf(suite.description) !== -1;
    });

    for (const suite of filteredSuites) {
      if (configService.isBreakOnError() && specService.getStatus()) {
        break;
      }
      await suite.asyncRun(coreContext);
    }
  }

  // async mode: Promise concurrency pool executes parallelSuites, then non-parallelizable segment.
  async asyncParallelRun(coreContext: Core): Promise<void> {
    const cService = coreContext.getDefaultService('config');
    const spService = coreContext.getDefaultService('spec');
    const sService = coreContext.getDefaultService('suite');
    if (cService === null || spService === null || sService === null) {
      return;
    }
    const configService = cService as ConfigService;
    const specService = spService as SpecService;
    const suiteService = sService as SuiteService;
    const maxConcVal = configService.maxConcurrency;
    const maxConcurrency: number = maxConcVal !== null ? maxConcVal : 8;

    const nonParallelizableDescs = suiteService.collectTopLevelNonParallelizableSuites(this, configService);

    const parallelSuites = this.childSuites.filter((suite: StaticSuite) => {
      return nonParallelizableDescs.indexOf(suite.description) === -1;
    });
    const nonParallelizableSuites = this.childSuites.filter((suite: StaticSuite) => {
      return nonParallelizableDescs.indexOf(suite.description) !== -1;
    });

    // Record suite-level concurrency count for it-level pool sizing.
    configService.parallelSuitesCount = parallelSuites.length;

    await this.runConcurrentSuites(parallelSuites, maxConcurrency, coreContext);

    for (const suite of nonParallelizableSuites) {
      if (configService.isBreakOnError() && specService.getStatus()) {
        break;
      }
      await suite.asyncRun(coreContext);
    }
  }

  // Concurrency pool: limit simultaneously pending suite Promises to maxConcurrency.
  async runConcurrentSuites(suites: StaticSuite[], maxConcurrency: number, coreContext: Core): Promise<void> {
    const total = suites.length;
    let index = 0;
    let running: PoolEntry[] = [];

    while (index < total || running.length > 0) {
      while (running.length < maxConcurrency && index < total) {
        const entry = new PoolEntry();
        const idx = index;
        entry.promise = suites[idx].asyncRun(coreContext)
          .then(() => { entry.settled = true; })
          .catch(() => { entry.settled = true; });
        index++;
        running.push(entry);
      }
      if (running.length > 0) {
        const promises = running.map((e: PoolEntry) => e.promise);
        await Promise.race(promises);
        running = running.filter((e: PoolEntry) => !e.settled);
      }
    }
  }
}

export { StaticSuite };
