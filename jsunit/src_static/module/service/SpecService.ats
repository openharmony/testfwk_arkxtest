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

import { ServiceAttrIF, ApiIF, ItOptions } from '../../interface';
import { NestFilter } from '../config/Filter';
import { Core } from '../../core';
import { StaticSpec } from './StaticSpec';
import { StaticSuite } from './StaticSuite';
import { TAG } from '../../Constant';
import {
  processFunc,
  processFuncWithArgOne,
  processFuncWithArgTwo,
  getFunctionArgumentsCount
} from '../../util';
import { SuiteService } from './SuiteService';
import { ConfigService } from '../config/configService';
import DataDriver from '../config/DataDriver';
import { ItfnType, AnyType } from '../types/common';
class SpecService {
  public id: string;
  public totalTest: int;
  public hasError: boolean;
  public skipSpecNum: int;
  public isSkipSpec: boolean;
  public specSkipReason: string;
  public coreContext: Core | null;
  public currentRunningSpec: StaticSpec | null;
  constructor(attr: ServiceAttrIF) {
    this.id = attr.id;
    this.totalTest = 0;
    this.hasError = false;
    this.skipSpecNum = 0;
    this.isSkipSpec = false;
    this.specSkipReason = '';
    this.coreContext = null;
    this.currentRunningSpec = new StaticSpec({ description: '', fi: 0, fn: (): void => {} });
  }

  init(coreContext: Core): void {
    this.coreContext = coreContext;
  }

  setCurrentRunningSpec(spec: StaticSpec | null): void {
    this.currentRunningSpec = spec;
  }

  setStatus(hasError: boolean): void {
    this.hasError = hasError;
  }

  getStatus(): boolean {
    return this.hasError;
  }

  getTestTotal(): int {
    return this.totalTest;
  }

  getCurrentRunningSpec(): StaticSpec | null {
    return this.currentRunningSpec;
  }
  getSkipSpecNum(): int {
    return this.skipSpecNum;
  }

  initSpecService(): void {
    this.isSkipSpec = false;
    this.specSkipReason = '';
  }

  it(desc: string, filter: int, func: ItfnType, arg4?: number | ItOptions, arg5?: string): void {
    const coreContext = this.coreContext;
    if (coreContext !== null) {
      const suiteService = coreContext.getDefaultService('suite');
      const configService = coreContext.getDefaultService('config');

      if (suiteService !== null && configService !== null) {
        const sService = suiteService as SuiteService;
        const cService = configService as ConfigService;
        // Worker parallel mode: skip it registration outside assignedSuites.
        if (cService.parallel.executeMode === 'parallel' && cService.parallel.assignedSuites !== null &&
          (cService.parallel.assignedSuites as int[]).length > 0) {
          const stack = sService.suitesStack;
          const topLevelSuite = stack.length > 1 ? stack[1] : stack[0];
          const topLevelIdx: int = sService.rootSuite.childSuites.indexOf(topLevelSuite);
          if ((cService.parallel.assignedSuites as int[]).indexOf(topLevelIdx) === -1) {
            return;
          }
        }
        // Parameter disambiguation:
        //   it(name, attr, fn, timeout: number, tag?: string)  -> historical signature
        //   it(name, attr, fn, opt: ItOptions)                  -> new signature with parallelizable flag
        let timeout: number | undefined = undefined;
        let tag: string | undefined = undefined;
        let isParallelizable: boolean = true;
        if (typeof arg4 === 'number') {
          timeout = arg4 as number;
          tag = arg5;
        } else if (arg4 !== undefined && arg4 !== null) {
          const opt = arg4 as ItOptions;
          timeout = opt.timeout;
          tag = opt.tag;
          isParallelizable = opt.parallelizable !== false;
        }
        // Downward propagation: ancestor suite parallelizable:false forces spec serial.
        for (const openSuite of sService.suitesStack) {
          if (openSuite.isParallelizable === false) {
            isParallelizable = false;
            break;
          }
        }
        let isFilter = new NestFilter().filterNestName(
          sService.targetSuiteArray,
          sService.targetSpecArray,
          sService.suitesStack,
          desc
        );
        if (cService.testTag.length > 0 && cService.filterWithTestTag(tag)) {
          this.initSpecService();
          return;
        }
        if (cService.filterWithNest(desc, filter)) {
          this.initSpecService();
          return;
        }
        const curSuite = sService.getCurrentRunningSuite() as StaticSuite;
        if (cService.filterDesc(curSuite.description, desc, filter) && isFilter && !sService.fullRun) {
          this.initSpecService();
        } else {
          const argsCount = getFunctionArgumentsCount(func);

          let processedFunc: (() => Promise<void>) | ((paramItem: AnyType) => Promise<void>) = (): Promise<void> => {
            return Promise.resolve();
          };
          if (argsCount === 2) {
            const fn = func as (done: () => void, param: AnyType) => void;
            processedFunc = processFuncWithArgTwo(coreContext, fn, timeout);
          } else if (argsCount === 1) {
            const fn = func as (done: () => void) => void;
            processedFunc = processFuncWithArgOne(coreContext, fn, timeout);
          } else {
            const fn = func as () => void;
            processedFunc = processFunc(coreContext, fn, timeout);
          }
          const spec = new StaticSpec({
            description: desc, fi: filter, asyncFn: processedFunc, isParallelizable: isParallelizable
          });
          if (this.isSkipSpec) {
            spec.isSkip = true;
            spec.skipReason = this.specSkipReason;
          }
          this.initSpecService();
          if (cService.runSkipped === 'skipped' && !spec.isSkip) {
            console.info(`${TAG} runSkipped is skipped , just run xit, don't run it: ${spec.description}`);
            return;
          }

          if (curSuite.isSkip && !spec.isSkip) {
            cService.filterXdescribe.push(curSuite.description);
          }
          if (cService.dryRun !== 'true') {
            const dataDriverMap = coreContext.getServices('dataDriver');
            if (dataDriverMap) {
              const dataDriver = dataDriverMap.get('dataDriver') as DataDriver;
              const specStress = dataDriver.getSpecStress(desc);
              for (let i = 1; i < specStress; i++) {
                  this.totalTest++;
                  curSuite.pushSpec(spec);
              }
            }
            let stress = cService.getStress(); // 命令配置压力测试
            for (let i = 1; i < stress; i++) {
              this.totalTest++;
              curSuite.pushSpec(spec);
            }
          }

          this.totalTest++;
          curSuite.pushSpec(spec);
        }
      }
    }
  }

  xit(desc: string, filter: int, func: ItfnType, reason: string): void {
    const coreContext = this.coreContext;
    if (coreContext) {
      const suiteService = coreContext.getDefaultService('suite');
      const configService = coreContext.getDefaultService('config');
      if (suiteService !== null && configService !== null) {
        const sService = suiteService as SuiteService;
        const cService = configService as ConfigService;
        if (!cService.skipMessage && cService.runSkipped !== 'all') {
          if (cService.runSkipped != null && cService.runSkipped !== '') {
            let finalDesc = '';
            sService.suitesStack.map((suite: StaticSuite) => {
              finalDesc = finalDesc + '.' + suite.description;
            });
            finalDesc = (finalDesc + '#' + desc).substring(2);
            if (cService.checkIfSpecInSkipRun(finalDesc)) {
              console.info(`${TAG} runSkipped spec: ${desc}`);
            } else {
              console.info(
                reason == null ? `${TAG} skip spec: ${desc}` : `${TAG} skip spec: ${desc}, and the reason is ${reason}`
              );
              return;
            }
          } else {
            console.info(
              reason == null ? `${TAG} skip spec: ${desc}` : `${TAG} skip spec: ${desc}, and the reason is ${reason}`
            );
            return;
          }
        }
        this.skipSpecNum++;
        this.isSkipSpec = true;
        this.specSkipReason = reason;
        this.it(desc, filter, func);
      }
    }
  }

  apis(): ApiIF {
    const _this = this;
    return {
      name: 'SpecService',
      it: (desc: string, filter: int, func: ItfnType, arg4?: number | ItOptions, arg5?: string) => {
        return _this.it(desc, filter, func, arg4, arg5);
      },
      xit: (desc: string, filter: int, func: ItfnType, reason: string) => {
        return _this.xit(desc, filter, func, reason);
      },
    };
  }
}

export { SpecService };
