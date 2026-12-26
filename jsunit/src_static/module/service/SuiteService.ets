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
import { ServiceAttrIF, TestcaseSummaryIF, ItItemIF, ConfigIf, DryrunResultIF, ApiIF, SuiteOptions } from '../../interface';
import { StaticSuite } from './StaticSuite';
import { StaticSpec } from './StaticSpec';
import { TAG } from '../../Constant';
import { Core } from '../../core';
import { processFunc, processFuncWithArgOne, getFunctionArgumentsCount } from '../../util';
import { SysTestKit } from '../kit/SysTestKit';
import { AssertException } from './AssertException';
import { ConfigService } from '../config/configService';
import { SpecService } from './SpecService';
import DataDriver from '../config/DataDriver';
import { HookFuncType } from '../types/common';

class SuiteService {
  public id: string;
  public rootSuite: StaticSuite;
  public currentRunningSuite: StaticSuite;
  public suitesStack: Array<StaticSuite>;
  public suiteSkipReason: string;
  public isSkipSuite: boolean;
  public coreContext: Core | null;
  public currentRunningSuiteDesc: string;
  public fullRun: boolean;
  public targetSuiteArray: Array<string>;
  public targetSpecArray: Array<string>;
  private dryrunResult: DryrunResultIF;
  public msgHandle: concurrency.MessageHandler |null = null;
  constructor(attr: ServiceAttrIF) {
    this.id = attr.id;
    this.rootSuite = new StaticSuite({
      description: '',
    });
    this.currentRunningSuite = this.rootSuite;
    this.suitesStack = new Array<StaticSuite>(this.rootSuite);
    this.targetSuiteArray = new Array<string>();
    this.targetSpecArray = new Array<string>();
    this.currentRunningSuiteDesc = '';
    this.fullRun = false;
    this.isSkipSuite = false;
    this.suiteSkipReason = '';
    this.coreContext = null;
    this.msgHandle = null;
    const suites = new Array<Map<string, Array<ConfigIf>>>();
    const skipSuites = new Array<Map<string, Array<ConfigIf>>>();
    this.dryrunResult = {
      suites,
      skipSuites,
    };
  }

  describe(desc: string, optionsOrFunc: SuiteOptions | (() => void), func?: (() => void)): void {
    const core = this.coreContext;
    if (core) {
      const cc = core as Core;
      const cService = cc.getDefaultService('config');
      if (cService !== null) {
        const configService = cService as ConfigService;
        // Disambiguate describe(desc, func) vs describe(desc, options, func)
        let options: SuiteOptions = {};
        let callback: () => void = (): void => {};
        if (func !== undefined && func !== null) {
          options = optionsOrFunc as SuiteOptions;
          callback = func as () => void;
        } else if (typeof optionsOrFunc === 'function') {
          callback = optionsOrFunc as () => void;
        } else {
          options = optionsOrFunc as SuiteOptions;
        }
        if (
          this.suitesStack.some((suite: StaticSuite) => {
            return suite.description === desc;
          })
        ) {
          console.error(`${TAG} Loop nesting occurs : ${desc}`);
          this.suiteSkipReason = '';
          this.isSkipSuite = false;
          return;
        }
        const isFilter = this.analyzeConfigServiceClass(configService.className, desc);
        if (configService.filterSuite(desc) && isFilter) {
          if (this.currentRunningSuite.description === '' || this.currentRunningSuite.description == null) {
            console.info(`${TAG}filter suite : ${desc}`);
            this.suiteSkipReason = '';
            this.isSkipSuite = false;
            return;
          }
        }
        const suite = new StaticSuite({ description: desc });
        // Parse options.parallelizable
        if (options.parallelizable === true) {
          suite.isParallelizable = true;
        } else if (options.parallelizable === false) {
          suite.isParallelizable = false;
        }
        if (this.isSkipSuite) {
          suite.isSkip = true;
          suite.skipReason = this.suiteSkipReason;
        }
        this.suiteSkipReason = '';
        this.isSkipSuite = false;

        const dataDriverMap = core.getServices('dataDriver');
        if (dataDriverMap && configService.dryRun !== 'true') {
          const dataDriver = dataDriverMap.get('dataDriver') as DataDriver;
          const suiteStress = dataDriver.getSuiteStress(desc);
          for (let i = 1; i < suiteStress; i++) {
            this.currentRunningSuite.childSuites.push(suite);
          }
        }
        this.currentRunningSuite.childSuites.push(suite);
        this.currentRunningSuite = suite;
        this.suitesStack.push(suite);
        try {
          callback()
        } catch (err) {
          console.info(`${TAG} describe ${desc} 执行报错： ${(err as Error).message}`);
          console.info(`${(err as Error).stack}`);
        }
        this.suitesStack.pop();

        const staticService = this.suitesStack.pop();
        if (staticService) {
          this.currentRunningSuite = staticService;
          this.suitesStack.push(staticService);
        }
      }
    }
  }
  xdescribe(desc: string, func: () => void, reason: string): void {
    const core = this.coreContext;
    if (core) {
      const cc = core as Core;
      const cService = cc.getDefaultService('config');
      if (cService !== null) {
        const configService = cService as ConfigService;
        if (!configService.skipMessage && configService.runSkipped !== 'all') {
          if (configService.runSkipped != null && configService.runSkipped !== '') {
            let finalDesc = '';
            this.suitesStack.map((suite: StaticSuite) => {
              finalDesc = finalDesc + '.' + suite.description;
            });
            finalDesc = (finalDesc + '.' + desc).substring(2);
            console.info(`${TAG} finalDesc ${finalDesc}`);
            if (configService.checkIfSuiteInSkipRun(finalDesc)) {
              console.info(`${TAG} runSkipped suite: ${desc}`);
            } else {
              console.info(
                reason == null
                  ? `${TAG} skip suite: ${desc}`
                  : `${TAG} skip suite: ${desc}, and the reason is ${reason}`
              );
              return;
            }
          } else {
            console.info(
              reason == null ? `${TAG} skip suite: ${desc}` : `${TAG} skip suite: ${desc}, and the reason is ${reason}`
            );
            return;
          }
        }
        this.isSkipSuite = true;
        this.suiteSkipReason = reason;
        this.describe(desc, func);
      }
    }
    return;
  }

  handleHookFunction(core: Core, func: HookFuncType): () => Promise<void> {
    const argsCount = getFunctionArgumentsCount(func);
    let fn: () => Promise<void>;
    if (argsCount === 1) {
      fn = processFuncWithArgOne(core, func as ((done: () => void) => void));
    } else {
      fn = processFunc(core, func as (() => void));
    }
    return fn
  }

  beforeAll(func: HookFuncType): void {
    const core = this.coreContext;
    if (core !== null) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.beforeAll.add(fn);
    }
  }

  beforeEach(func: HookFuncType): void {
    const core = this.coreContext;
    if (core !== null) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.beforeEach.add(fn);
    }
  }

  beforeEachIt(func: HookFuncType): void {
    const core = this.coreContext;
    if (core !== null) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.beforeEachIt.add(fn);
    }
  }
  beforeItSpecified(itDescs: string | string[], func: HookFuncType): void {
    const core = this.coreContext;
    if (core !== null) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.beforeItSpecified.set(itDescs, fn);
    }
  }

  afterItSpecified(itDescs: string | string[], func: HookFuncType): void {
    const core = this.coreContext;
    if (core !== null) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.afterItSpecified.set(itDescs, fn);
    }
  }

  afterAll(func: HookFuncType): void {
    const core = this.coreContext;
    if (core !== null) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.afterAll.add(fn);
    }
  }

  afterEach(func: HookFuncType): void {
    const core = this.coreContext;
    if (core) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.afterEach.add(fn);
    }
  }

  afterEachIt(func: HookFuncType): void {
    const core = this.coreContext;
    if (core) {
      const fn = this.handleHookFunction(core as Core, func);
      this.currentRunningSuite.afterEachIt.add(fn);
    }
  }

  getCurrentRunningSuite(): StaticSuite {
    return this.currentRunningSuite;
  }

  setCurrentRunningSuite(suite: StaticSuite): void {
    this.currentRunningSuite = suite;
  }

  getRootSuite(): StaticSuite {
    return this.rootSuite;
  }

  getCurrentRunningSuiteDesc(): string {
    return this.currentRunningSuiteDesc;
  }
  setCurrentRunningSuiteDesc(suite: StaticSuite, currentSuite: StaticSuite, prefix: string): void {
    if (suite != null && suite === currentSuite) {
      this.currentRunningSuiteDesc = prefix;
    } else if (suite != null && suite !== currentSuite) {
      suite.childSuites.forEach((it: StaticSuite) => {
        let temp = prefix;
        if (it.description != null || it.description !== '') {
          temp = prefix === '' ? it.description : prefix + '.' + it.description;
        }
        this.setCurrentRunningSuiteDesc(it, currentSuite, temp);
      });
    }
  }
  analyzeConfigServiceClass(configServiceClass: string, desc: string): boolean {
    if (configServiceClass == null || configServiceClass === '') {
      this.fullRun = true;
      return false;
    }
    const targetList = configServiceClass.split(',');
    const targetArray = new Array<string>();
    for (let target of targetList) {
      targetArray.push(target);
    }
    const mapList = targetArray.map((item: string) => item.trim());
    const mapArray = new Array<string>();
    for (let mapValue of mapList) {
      mapArray.push(mapValue);
    }
    const filterList = mapArray.filter((item: string) => item !== '');
    if (this.targetSuiteArray.length === 0) {
      for (let target of filterList) {
        if (target.includes('#')) {
          this.targetSpecArray.push(target);
        } else {
          this.targetSuiteArray.push(target);
        }
      }
    }
    return targetArray.indexOf(desc) === -1;
  }
  traversalResults(suite: StaticSuite, obj: TestcaseSummaryIF, breakOnError: boolean): void {
    if (suite.childSuites.length === 0 && suite.specs.length === 0) {
      return;
    }
    if (suite.specs.length > 0 && obj) {
      for (const itItem of suite.specs) {
        obj.total++;
        const itInfo: ItItemIF = {
          currentThreadName: 'mainThread',
          description: suite.description + '#' + itItem.description,
          result: -3,
        };
        if (this.msgHandle !== null) {
          const msgHandle = this.msgHandle as concurrency.MessageHandler;
          itInfo.currentThreadName = msgHandle.getWorker().getName();
        }
        obj.itItemList.push(itInfo);
        if (breakOnError && (obj.error > 0 || obj.failure > 0)) {
          // breakOnError模式
          continue;
        }
        if (itItem.error) {
          obj.error++;
          itInfo.result = -1;
        } else if (itItem.fail) {
          obj.failure++;
          itInfo.result = -2;
        } else if (itItem.pass === true) {
          obj.pass++;
          itInfo.result = 0;
        }
      }
    }

    obj.duration += suite.duration;

    if (suite.childSuites.length > 0) {
      for (const suiteItem of suite.childSuites) {
        this.traversalResults(suiteItem, obj, breakOnError);
      }
    }
    return;
  }

  async setSuiteResults(suite: StaticSuite, error: Error, coreContext: Core): Promise<void> {
    if (suite.specs.length > 0) {
      const specService = coreContext.getDefaultService('spec');
      if (specService !== null) {
        const ss = specService as SpecService;
        for (const specItem of suite.specs) {
          ss.setCurrentRunningSpec(specItem);
          if ((error as Error) instanceof AssertException) {
            specItem.fail = error;
          } else {
            specItem.error = error;
          }
          await coreContext.fireEvents('spec', 'specStart');
          await coreContext.fireEvents('spec', 'specDone');
        }
      }
    }
    if (suite.childSuites.length > 0) {
      for (const suiteItem of suite.childSuites) {
        await this.setSuiteResults(suiteItem, error, coreContext);
      }
    }
  }

  getSummary(): TestcaseSummaryIF {
    const core = this.coreContext;
    const obj: TestcaseSummaryIF = {
      total: 0,
      failure: 0,
      error: 0,
      pass: 0,
      ignore: 0,
      duration: 0,
      itItemList: new Array<ItItemIF>(),
    };
    if (core) {
      const suiteService = core.getDefaultService('suite');
      const specService = core.getDefaultService('spec');
      const configService = core.getDefaultService('config');
      if (suiteService !== null && specService !== null && configService !== null) {
        const suiteS = suiteService as SuiteService;
        const specS = specService as SpecService;
        const configS = configService as ConfigService;
        const rootSuite = suiteS.rootSuite;
        const breakOnError = configS.isBreakOnError();
        const isError = specS.getStatus();
        const isBreaKOnError = breakOnError && isError;

        // In worker mode with assignedSuites, only count suites assigned to this worker.
        let childrenSuite = rootSuite.childSuites as Array<StaticSuite>;
        if (configS.parallel.executeMode === 'parallel' && configS.parallel.assignedSuites !== null &&
          (configS.parallel.assignedSuites as int[]).length > 0) {
          const assigned = configS.parallel.assignedSuites as int[];
          const filtered: StaticSuite[] = [];
          for (let i: int = 0; i < rootSuite.childSuites.length; i++) {
            if (assigned.indexOf(i) !== -1) {
              filtered.push(rootSuite.childSuites[i]);
            }
          }
          childrenSuite = filtered as Array<StaticSuite>;
        }
        for (const suiteItem of childrenSuite) {
          this.traversalResults(suiteItem, obj, isBreaKOnError);
        }
        obj.ignore = obj.total - obj.pass - obj.failure - obj.error;
      }
    }
    return obj;
  }

  init(coreContext: Core): void {
    this.coreContext = coreContext;
  }

  getDryResultStr(dryrunResult: DryrunResultIF): string {
    let message = '{';
    const cls = Class.of(dryrunResult);
    let keys = new Array<string>();
    let values = new Array<Array<Map<string, Array<ConfigIf>>>>();
    for (const field of reflect.getInstanceFieldsRecursive(cls)) {
      const fieldValue = field.getValue(dryrunResult);
      if (!fieldValue || !Array.isArray(fieldValue)) {
        continue;
      }
      const fieldName = field.getName();
      keys.push(fieldName);
      values.push(fieldValue as Array<Map<string, Array<ConfigIf>>>);
    }
    for (let i = 0; i < keys.length; i++) {
      const suiteKey = keys[i];
      const suiteValue = values[i];
      message += `"${suiteKey}":[`;
      for (const itMap of suiteValue) {
        message += '{';
        for (const itMapArray of itMap.entries()) {
          if (!itMapArray) {
            continue;
          }
          const itKey = itMapArray[0];
          const itValue = itMapArray[1];
          if (!itValue || !Array.isArray(itValue)) {
            continue;
          }
          const itValueArray = itValue as Array<ConfigIf>;
          message += `"${itKey}":[`;
          for (const configInfo of itValueArray) {
            if (!configInfo) {
              continue;
            }
            message += JSON.stringify(configInfo) + ',';
          }
          message = message.slice(0, -1);
          message += '],';
        }
        message = message.slice(0, -1);
        message += '},';
      }
      message = message.slice(0, -1);
      message += '],';
    }
    message = message.slice(0, -1);
    message += '}';
    return message;
  }

  async dryRun(abilityDelegator: abilityDelegatorRegistry.AbilityDelegator): Promise<void> {
    const suiteArray = new Array<Map<string, Array<ConfigIf>>>();
    const skipSuiteArray = new Array<Map<string, Array<ConfigIf>>>();
    this.analyzeSuitesArray(new Array<string>(), suiteArray, skipSuiteArray, this.rootSuite);
    const core = this.coreContext;
    if (core) {
      const configService = core.getDefaultService('config');
      if (configService !== null) {
        const configS = configService as ConfigService;
        if (configS.skipMessage) {
          this.dryrunResult = {
            suites: suiteArray,
            skipSuites: skipSuiteArray,
          };
        } else {
          this.dryrunResult = {
            suites: suiteArray,
          };
        }
        const message = this.getDryResultStr(this.dryrunResult);
        const strLen = message.length;
        const maxLen = 500;
        const maxCount = Math.floor(strLen / maxLen);
        for (let count = 0; count <= maxCount; count++) {
          await SysTestKit.print(message.substring(count * maxLen, (count + 1) * maxLen));
        }
        console.info(`${TAG}dryRun print success`);
        abilityDelegator.finishTest('dry run finished!!!', 0);
      }
    }
  }
  analyzeSuitesArray(
    prefixStack: Array<string>,
    suiteArray: Array<Map<string, Array<ConfigIf>>>,
    skipSuiteArray: Array<Map<string, Array<ConfigIf>>>,
    rootSuite: StaticSuite
  ): void {
    rootSuite.childSuites.map((suite: StaticSuite) => {
      if (suite.description != null && suite.description !== '') {
        let prefix = '';
        if (prefixStack.length > 0) {
          prefix = prefixStack.join('.') + '.' + suite.description;
        } else {
          prefix = suite.description;
        }
        prefixStack.push(suite.description);
        const temp = new Map<string, Array<ConfigIf>>();
        temp.set(prefix, new Array<ConfigIf>());
        const skipTemp = new Map<string, Array<ConfigIf>>();
        skipTemp.set(prefix, new Array<ConfigIf>());
        suite.specs.map((spec: StaticSpec) => {
          const it: ConfigIf = { itName: spec.description };
          const skipArr = skipTemp.get(prefix);
          const tempArr = temp.get(prefix);
          if (spec.isSkip) {
            if (skipArr) {
              skipArr.push(it);
            }
          } else if (tempArr) {
            tempArr.push(it);
          }
        });
        suiteArray.push(temp);
        skipSuiteArray.push(skipTemp);
      }
      this.analyzeSuitesArray(prefixStack, suiteArray, skipSuiteArray, suite);
      prefixStack.pop();
    });
  }

  getAllChildSuiteNum(suite: StaticSuite, specArray: Array<StaticSpec>): void {
    if (suite.specs != null) {
      suite.specs.forEach((spec: StaticSpec) => {
        specArray.push(spec);
      });
    }
    if (suite.childSuites != null) {
      suite.childSuites.forEach((it: StaticSuite) => {
        this.getAllChildSuiteNum(it, specArray);
      });
    }
  }

  async executeCases(core: Core): Promise<void> {
    await core.fireEvents('task', 'taskStart');
    await this.rootSuite.asyncRun(core);
    await core.fireEvents('task', 'taskDone');
  }

  execute(): void {
    const cc = this.coreContext;
    if (cc) {
      const core = cc as Core;
      const configS = core.getDefaultService('config');
      if (configS !== null) {
        const configService = configS as ConfigService;
        if (configService.filterValid.length !== 0) {
          core.fireEvents('task', 'incorrectFormat');
          return;
        }
        if (configService.filterXdescribe.length !== 0) {
          core.fireEvents('task', 'incorrectTestSuiteFormat');
          return;
        }
        if (configService.isRandom() && this.rootSuite.childSuites.length > 0) {
          this.rootSuite.childSuites.sort((a: StaticSuite, b: StaticSuite) => {
            return Math.random() > 0.5 ? -1 : 1;
          });
          this.currentRunningSuite = this.rootSuite.childSuites[0];
        }
        let asyncExecute = async () => {
          await core.fireEvents('task', 'taskStart');
          // Mode-based dispatch: parallel -> parallelRun, serial -> asyncRun
          if (configService.parallel.executeMode === 'parallel' && configService.parallel.assignedSuites !== null) {
            await this.rootSuite.parallelRun(core);
          } else {
            await this.rootSuite.asyncRun(core);
          }
        };
        asyncExecute().then(async () => {
          await core.fireEvents('task', 'taskDone');
        });
      }
    }
  }

  // Get all top-level suite description names (for logging).
  getAllTopLevelSuiteDescs(): string[] {
    const result: string[] = [];
    for (const suite of this.rootSuite.childSuites) {
      if (suite.description !== '') {
        result.push(suite.description);
      }
    }
    return result;
  }

  // Get all top-level suite indices (for parallel distribution — index-based).
  getAllTopLevelSuiteIndices(): int[] {
    const result: int[] = [];
    for (let i = 0; i < this.rootSuite.childSuites.length; i++) {
      if (this.rootSuite.childSuites[i].description !== '') {
        result.push(i);
      }
    }
    return result;
  }

  // Collect top-level non-parallelizable describes.
  // Only checks the top-level suite's own isParallelizable flag.
  // Child suites' parallelizable:false only affects their own specs,
  // does NOT pull the parent into the serial segment.
  collectTopLevelNonParallelizableSuites(rootSuite: StaticSuite, configService: ConfigService): int[] {
    const nonParallelizableTopLevel: int[] = [];
    for (let i = 0; i < rootSuite.childSuites.length; i++) {
      if (rootSuite.childSuites[i].isParallelizable === false) {
        nonParallelizableTopLevel.push(i);
      }
    }
    return nonParallelizableTopLevel;
  }

  // Worker mode: main thread executes non-parallelizable describes after workers complete.
  async runSerialPhase(rootSuite: StaticSuite, coreContext: Core): Promise<void> {
    const configService = coreContext.getDefaultService('config') as ConfigService;
    const specService = coreContext.getDefaultService('spec') as SpecService;
    if (configService === null || specService === null) {
      return;
    }
    const nonParallelizableIndices = this.collectTopLevelNonParallelizableSuites(rootSuite, configService);
    const nonParallelizableSuites: StaticSuite[] = [];
    for (let i: int = 0; i < rootSuite.childSuites.length; i++) {
      if (nonParallelizableIndices.indexOf(i) !== -1) {
        nonParallelizableSuites.push(rootSuite.childSuites[i]);
      }
    }
    const serialSpecs: StaticSpec[] = [];
    for (const suite of nonParallelizableSuites) {
      this.getAllChildSuiteNum(suite, serialSpecs);
    }
    // totalTest is set by the caller (hypiumParallelTest) to the global spec count,
    // do not override it here with serial-only count.
    for (const suite of nonParallelizableSuites) {
      if (configService.isBreakOnError() && specService.getStatus()) {
        break;
      }
      await suite.asyncRun(coreContext);
    }
  }

  apis(): ApiIF {
    const _this = this;
    return {
      name: 'SuiteService',
      describe: (desc: string, optionsOrFunc: SuiteOptions | (() => void), func?: (() => void)) => {
        return _this.describe(desc, optionsOrFunc, func);
      },
      xdescribe: (desc: string, func: () => void, reason: string) => {
        return _this.xdescribe(desc, func, reason);
      },
      beforeItSpecified: (itDescs: string | string[], func: HookFuncType) => {
        return _this.beforeItSpecified(itDescs, func);
      },
      afterItSpecified: (itDescs: string | string[], func: HookFuncType) => {
        return _this.afterItSpecified(itDescs, func);
      },
      beforeAll: (func: HookFuncType) => {
        return _this.beforeAll(func);
      },
      beforeEach: (func: HookFuncType) => {
        return _this.beforeEach(func);
      },
      beforeEachIt: (func: HookFuncType) => {
        return _this.beforeEachIt(func);
      },
      afterAll: (func: HookFuncType) => {
        return _this.afterAll(func);
      },
      afterEach: (func: HookFuncType) => {
        return _this.afterEach(func);
      },
      afterEachIt: (func: HookFuncType) => {
        return _this.afterEachIt(func);
      },
    };
  }
}

export { SuiteService };
