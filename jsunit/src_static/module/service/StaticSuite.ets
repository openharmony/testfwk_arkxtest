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
      if (e.expectMsg !== '') {
        specItem.expectMsg = e.expectMsg;
      }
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
    const enableItConcurrency = configService.parallel.executeMode === 'parallel';
    const isAsyncConcurrent = false; // parallel mode always uses Worker for suite-level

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
      await this.runConcurrentSpecs(concurrentSpecs, coreContext);
    }

    // 2. Serial segment after.
    await this.runSerialSpecSegment(serialSpecs, coreContext, specService, suiteService, isAsyncConcurrent);
  }

  // It-level concurrency pool: executes concurrent specs via a Promise.race pool
  // with size = maxConcurrency (default 5). Each spec runs the FULL hook chain.
  // currentRunningSpec is re-bound before each await boundary.
  // Extracted from runConcurrentSpecs: computes it-level pool size.
  private computeItPoolSize(configService: ConfigService): number {
    const maxConcVal = configService.parallel.maxConcurrency;
    const result: number = maxConcVal !== null ? maxConcVal : 5;
    return result;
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
    if (this.description !== '') {
      suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
      await coreContext.fireEvents('suite', 'suiteStart');
    }

    await this.runSuiteHooks(coreContext, specService, suiteService);

    if (this.description !== '') {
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
    suiteService: SuiteService
  ): Promise<void> {
    try {
      await this.runAsyncHookFunc(this.beforeAll, 'beforeAll');
    } catch (error) {
      if (error) {
        console.error(`${TAG}${(error as Error).stack}`);
        this.hookError = error as Error;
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

  // Worker parallel mode: execute only suites assigned to current worker, in order.
  async parallelRun(coreContext: Core): Promise<void> {
    const cService = coreContext.getDefaultService('config');
    const spService = coreContext.getDefaultService('spec');
    if (cService === null || spService === null) {
      return;
    }
    const configService = cService as ConfigService;
    const specService = spService as SpecService;
    const rawAssigned = configService.parallel.assignedSuites;
    const assignedSuites: int[] = rawAssigned !== null ? rawAssigned : [];

    const filteredSuites: StaticSuite[] = [];
    for (let i: int = 0; i < this.childSuites.length; i++) {
      if (assignedSuites.indexOf(i) !== -1) {
        filteredSuites.push(this.childSuites[i]);
      }
    }

    for (const suite of filteredSuites) {
      if (configService.isBreakOnError() && specService.getStatus()) {
        break;
      }
      await suite.asyncRun(coreContext);
    }
  }

}

export { StaticSuite };
