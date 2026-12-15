/*
 * Copyright (c) 2021-2024 Huawei Device Co., Ltd.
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

import SysTestKit from './module/kit/SysTestKit';
import { TAG } from './Constant';
import LogExpectError from './module/report/LogExpectError';
import { NestFilter } from './module/config/Filter';
import FailureCaptureService from './module/failure/FailureCaptureService';
import worker from '@ohos.worker';

function assertTrueFun(actualValue) {
    let actualValueStr = (actualValue === null || actualValue === undefined) ? actualValue :actualValue.toString();
    let result = {
        pass: (actualValue) === true,
        message: 'expect true, actualValue is ' + actualValueStr
    };
    return result;
}

function assertEqualFun(actualValue, args) {
    let actualValueStr = (actualValue === null || actualValue === undefined) ? actualValue : actualValue.toString();
    let argsStr = (args[0] === null || args[0] === undefined) ? args[0] : args[0].toString();
    let msg = 'expect ' + actualValueStr + ' equals ' + argsStr;
    if (actualValue === args[0]) { // 数值相同,提示数据类型
        const aClassName = Object.prototype.toString.call(actualValue);
        const bClassName = Object.prototype.toString.call(args[0]);
        msg = 'expect ' + actualValueStr + aClassName + ' equals ' + argsStr + bClassName + 'strict mode inspect type';
    }
    let result = {
        pass: (actualValue) === args[0],
        expectValue: args[0],
        message: msg
    };
    return result;
}

function assertThrowFun(actual, args) {
    const result = {
        pass: false
    };
    if (typeof actual !== 'function') {
        result.message = 'toThrow\'s Actual should be a Function';
    } else {
        let hasThrow = false;
        let throwError;
        try {
            actual();
        } catch (e) {
            hasThrow = true;
            throwError = e;
        }
        if (!hasThrow) {
            result.message = 'function did not throw an exception';
        } else if (throwError && throwError.message === args[0]) {
            result.pass = true;
        } else {
            result.message = `expect to throw ${args[0]} , actual throw ${throwError.message}`;
        }
    }
    return result;
}

class AssertException extends Error {
    constructor(message) {
        super();
        this.name = 'AssertException';
        this.message = message;
    }
}

export class SkipError extends Error {
    constructor(message) {
        super();
        this.name = 'SkipError';
        this.message = message;
    }
}

function getFuncWithArgsZero(func, timeout, isStressTest) {
    return new Promise(async (resolve, reject) => {
        let timer = null;
        if (!isStressTest) {
            timer = setTimeout(() => {
                reject(new Error('execute timeout ' + timeout + 'ms'));
            }, timeout);
        }
        try {
            await func();
        } catch (err) {
            reject(err);
        }
        timer !== null ? clearTimeout(timer) : null;
        resolve();
    });
}

function getFuncWithArgsOne(func, timeout, isStressTest) {
    return new Promise(async (resolve, reject) => {
        let timer = null;
        if (!isStressTest) {
            timer = setTimeout(() => {
                reject(new Error('execute timeout ' + timeout + 'ms'));
            }, timeout);
        }

        function done() {
            timer !== null ? clearTimeout(timer) : null;
            resolve();
        }

        try {
            await func(done);
        } catch (err) {
            timer !== null ? clearTimeout(timer) : null;
            reject(err);
        }
    });
}

function getFuncWithArgsTwo(func, timeout, paramItem, isStressTest) {
    return new Promise(async (resolve, reject) => {
        let timer = null;
        if (!isStressTest) {
            timer = setTimeout(() => {
                reject(new Error('execute timeout ' + timeout + 'ms'));
            }, timeout);
        }

        function done() {
            timer !== null ? clearTimeout(timer) : null;
            resolve();
        }

        try {
            await func(done, paramItem);
        } catch (err) {
            timer !== null ? clearTimeout(timer) : null;
            reject(err);
        }
    });
}

function processFunc(coreContext, func, itTimeout) {
    let funcLen = func.length;
    let processedFunc;
    const config = coreContext.getDefaultService('config');
    const runnerTimeout = + (config.timeout === undefined || config.timeout === null ? 5000 : config.timeout);
    let timeout = runnerTimeout;
    if (itTimeout !== undefined) {
        if (Number.isFinite(itTimeout) && itTimeout > 0) {
            timeout = itTimeout;
        }
    }
    const isStressTest = (coreContext.getServices('dataDriver') !== undefined || config.getStress() > 1);
    switch (funcLen) {
        case 0: {
            processedFunc = function () {
                return getFuncWithArgsZero(func, timeout, isStressTest);
            };
            break;
        }
        case 1: {
            processedFunc = function () {
                return getFuncWithArgsOne(func, timeout, isStressTest);
            };
            break;
        }
        default: {
            processedFunc = function (paramItem) {
                return getFuncWithArgsTwo(func, timeout, paramItem, isStressTest);
            };
            break;
        }
    }
    return processedFunc;
}

function secureRandomNumber() {
    return crypto.randomBytes(8).readUInt32LE() / 0xffffffff;
}



class SuiteService {
    constructor(attr) {
        this.id = attr.id;
        this.rootSuite = new SuiteService.Suite({});
        this.currentRunningSuite = this.rootSuite;
        this.suitesStack = [this.rootSuite];
        this.targetSuiteArray = [];
        this.targetSpecArray = [];
        this.currentRunningSuiteDesc = null;
        this.fullRun = false;
        this.isSkipSuite = false;
        this.suiteSkipReason = null;
    }

    // Parses describe options (parallelizable).
    parseDescribeOptions(optionsOrFunc, func) {
        // Parameter type detection: support both describe(desc, func) and describe(desc, options, func)
        let options = {};
        let callback = func;
        if (typeof optionsOrFunc === 'function') {
            // Legacy signature: describe(desc, func)
            callback = optionsOrFunc;
        } else if (typeof optionsOrFunc === 'object' && optionsOrFunc !== null) {
            // New signature: describe(desc, options, func)
            options = optionsOrFunc;
        }
        return { options, callback };
    }

    // Applies parallelizable option to suite.
    applySuiteParallelizableOption(suite, options, desc) {
        // Parse options.parallelizable
        if (options.parallelizable === true) {
            suite.isParallelizable = true;
            console.info(`${TAG}describe "${desc}" marked as parallelizable`);
        } else if (options.parallelizable === false) {
            suite.isParallelizable = false;
            console.info(`${TAG}describe "${desc}" marked as not parallelizable`);
        }
    }

    // Supports two signatures:
    //   describe(desc, func)                  — legacy
    //   describe(desc, options, func)         — with { parallelizable } options
    describe(desc, optionsOrFunc, func) {
        const configService = this.coreContext.getDefaultService('config');
        const { options, callback } = this.parseDescribeOptions(optionsOrFunc, func);
        if (this.suitesStack.some(suite => { return suite.description === desc })) {
            console.error(`${TAG} Loop nesting occurs : ${desc}`);
            this.suiteSkipReason = '';
            this.isSkipSuite = false;
            return;
        }
        let isFilter = this.analyzeConfigServiceClass(configService.class, desc);
        if (configService.filterSuite(desc) && isFilter) {
            if (this.currentRunningSuite.description === '' || this.currentRunningSuite.description == null) {
                console.info(`${TAG}filter suite : ${desc}`);
                this.suiteSkipReason = '';
                this.isSkipSuite = false;
                return;
            }
        }
        const suite = new SuiteService.Suite({ description: desc });
        this.applySuiteParallelizableOption(suite, options, desc);
        if (this.isSkipSuite) {
            suite.isSkip = true;
            suite.skipReason = this.suiteSkipReason;
        }
        this.suiteSkipReason = '';
        this.isSkipSuite = false;
        if (typeof this.coreContext.getServices('dataDriver') !== 'undefined' && configService.dryRun !== 'true') {
            let suiteStress = this.coreContext.getServices('dataDriver').dataDriver.getSuiteStress(desc);
            for (let i = 1; i < suiteStress; i++) {
                this.currentRunningSuite.childSuites.push(suite);
            }
        }
        this.currentRunningSuite.childSuites.push(suite);
        this.currentRunningSuite = suite;
        this.suitesStack.push(suite);
        const res = callback.call();
        if (Object.prototype.toString.call(res) === '[object Promise]') {
            suite.isPromiseError = true;
        }
        this.suitesStack.pop();
        this.currentRunningSuite = this.suitesStack.pop();
        this.suitesStack.push(this.currentRunningSuite);
    }
    xdescribe(desc, func, reason) {
        const configService = this.coreContext.getDefaultService('config');
        if (!configService.skipMessage && configService.runSkipped !== 'all') {
            if (configService.runSkipped != null && configService.runSkipped !== '') {
                let finalDesc = '';
                this.suitesStack.map(suite => {
                    finalDesc = finalDesc + '.' + suite.description;
                });
                finalDesc = (finalDesc + '.' + desc).substring(2);
                console.info(`${TAG} finalDesc ${finalDesc}`);
                if (configService.checkIfSuiteInSkipRun(finalDesc)) {
                    console.info(`${TAG} runSkipped suite: ${desc}`);
                } else {
                    console.info(reason == null ? `${TAG} skip suite: ${desc}` : `${TAG} skip suite: ${desc}, and the reason is ${reason}`);
                    return;
                }
            } else {
                console.info(reason == null ? `${TAG} skip suite: ${desc}` : `${TAG} skip suite: ${desc}, and the reason is ${reason}`);
                return;
            }
        }
        this.isSkipSuite = true;
        this.suiteSkipReason = reason;
        this.describe(desc, func);
    }

    beforeAll(func) {
        this.currentRunningSuite.beforeAll.push(processFunc(this.coreContext, func));
    }

    beforeEach(func) {
        this.currentRunningSuite.beforeEach.push(processFunc(this.coreContext, func));
    }

    beforeEachIt(func) {
        this.currentRunningSuite.beforeEachIt.push(processFunc(this.coreContext, func));
    }

    beforeItSpecified(itDescs, func) {
        this.currentRunningSuite.beforeItSpecified.set(itDescs, processFunc(this.coreContext, func));
    }

    afterItSpecified(itDescs, func) {
        this.currentRunningSuite.afterItSpecified.set(itDescs, processFunc(this.coreContext, func));
    }

    afterAll(func) {
        this.currentRunningSuite.afterAll.push(processFunc(this.coreContext, func));
    }

    afterEach(func) {
        this.currentRunningSuite.afterEach.push(processFunc(this.coreContext, func));
    }

    afterEachIt(func) {
        this.currentRunningSuite.afterEachIt.push(processFunc(this.coreContext, func));
    }

    getCurrentRunningSuite() {
        return this.currentRunningSuite;
    }

    setCurrentRunningSuite(suite) {
        this.currentRunningSuite = suite;
    }

    getRootSuite() {
        return this.rootSuite;
    }

    getCurrentRunningSuiteDesc() {
        return this.currentRunningSuiteDesc;
    }


    setCurrentRunningSuiteDesc(suite, currentSuite, prefix) {
        if (suite != null && suite === currentSuite) {
            this.currentRunningSuiteDesc = prefix;
        } else if (suite != null && suite !== currentSuite) {
            suite.childSuites.forEach(it => {
                let temp = prefix;
                if (it.description != null || it.description !== '') {
                    temp = prefix === '' ? it.description : prefix + '.' + it.description;
                }
                this.setCurrentRunningSuiteDesc(it, currentSuite, temp);
            }
            );
        }
    }
    analyzeConfigServiceClass(configServiceClass, desc) {
        if (configServiceClass == null || configServiceClass === '') {
            this.fullRun = true;
            return false;
        }
        const targetArray = configServiceClass.split(',').map(item => item.trim()).filter(item => item !== '');
        if (this.targetSuiteArray.length === 0) {
            for (const target of targetArray) {
                if (target.includes('#')) {
                    this.targetSpecArray.push(target);
                } else {
                    this.targetSuiteArray.push(target);
                }
            }

        }
        return targetArray.indexOf(desc) === -1;

    }
    traversalResults(suite, obj, breakOnError) {
        if (suite.childSuites.length === 0 && suite.specs.length === 0) {
            return;
        }
        if (suite.specs.length > 0) {
            for (const itItem of suite.specs) {
                obj.total++;
                let itInfo = {
                    currentThreadName: 'mainThread',
                    description: suite.description + '#' + itItem.description,
                    result: -3
                };
                if (SysTestKit.workerPort !== null) {
                    itInfo.currentThreadName = SysTestKit.workerPort.name;
                }
                obj.itItemList.push(itInfo);
                if (breakOnError && (obj.error > 0 || obj.failure > 0)) { // breakOnError模式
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

    }

    async setSuiteResults(suite, error, coreContext) {
        if (suite.childSuites.length === 0 && suite.specs.length === 0) {
            return;
        }
        if (suite.specs.length > 0) {
            const specService = coreContext.getDefaultService('spec');
            const suiteSvc = coreContext.getDefaultService('suite');
            for (const specItem of suite.specs) {
                specService.setCurrentRunningSpec(specItem);
                if (suiteSvc) {
                    suiteSvc.setCurrentRunningSuite(suite);
                    suiteSvc.setCurrentRunningSuiteDesc(suiteSvc.getRootSuite(), suite, '');
                }
                specItem._suiteDesc = suiteSvc ? suiteSvc.getCurrentRunningSuiteDesc() : suite.description;
                if (error instanceof AssertException) {
                    specItem.fail = error;
                } else {
                    specItem.error = error;
                }
                await coreContext.fireEvents('spec', 'specStart', specItem);
                await coreContext.fireEvents('spec', 'specDone', specItem);
            }
        }
        if (suite.childSuites.length > 0) {
            for (const suiteItem of suite.childSuites) {
                await this.setSuiteResults(suiteItem, error, coreContext);
            }
        }
    }

    getSummary() {
        let suiteService = this.coreContext.getDefaultService('suite');
        let rootSuite = suiteService.rootSuite;
        const specService = this.coreContext.getDefaultService('spec');
        const configService = this.coreContext.getDefaultService('config');
        let breakOnError = configService.isBreakOnError();
        let isError = specService.getStatus();
        let isBreaKOnError = breakOnError && isError;
        // itItemList 保存当前用例执行情况, 发送到主线程用例计算最终结果
        let obj = { total: 0, failure: 0, error: 0, pass: 0, ignore: 0, duration: 0, itItemList: []};
        let suitesToCount = rootSuite.childSuites;
        if (configService.executeMode === 'worker' && configService.assignedSuites && configService.assignedSuites.length > 0) {
            const assigned = configService.assignedSuites;
            suitesToCount = rootSuite.childSuites.filter(
                suite => assigned.indexOf(suite.description) !== -1
            );
        }
        for (const suiteItem of suitesToCount) {
            this.traversalResults(suiteItem, obj, isBreaKOnError);
        }
        obj.ignore = obj.total - obj.pass - obj.failure - obj.error;
        return obj;
    }

    init(coreContext) {
        this.coreContext = coreContext;
    }

    traversalSuites(suite, obj, configService) {
        if (suite.childSuites.length === 0 && suite.specs.length === 0) {
            return [];
        }
        if (suite.specs.length > 0) {
            let itArray = [];
            for (const itItem of suite['specs']) {
                if (!configService.filterDesc(suite.description, itItem.description, itItem.fi, null)) {
                    itArray.push({ 'itName': itItem.description });
                }
            }
            obj[suite.description] = itArray;
        }
        if (suite.childSuites.length > 0) {
            let suiteArray = [];
            for (const suiteItem of suite.childSuites) {
                let suiteObj = {};
                this.traversalSuites(suiteItem, suiteObj, configService);
                if (!configService.filterSuite(suiteItem.description)) {
                    suiteArray.push(suiteObj);
                }
            }
            obj.suites = suiteArray;
        }
    }

    async dryRun(abilityDelegator) {
        console.info(`${TAG} rootSuite : ` + JSON.stringify(this.rootSuite));
        let obj = this.rootSuite;
        let prefixStack = [];
        let suiteArray = [];
        let skipSuiteArray = [];
        this.analyzeSuitesArray(prefixStack, suiteArray, skipSuiteArray, obj);
        const configService = this.coreContext.getDefaultService('config');
        let result;
        if (configService.skipMessage) {
            result = { 'suites': suiteArray, 'skipSuites': skipSuiteArray };
        } else {
            result = { 'suites': suiteArray };
        }
        let strJson = JSON.stringify(result);
        let strLen = strJson.length;
        let maxLen = 500;
        let maxCount = Math.floor(strLen / maxLen);
        for (let count = 0; count <= maxCount; count++) {
            await SysTestKit.print(strJson.substring(count * maxLen, (count + 1) * maxLen));
        }
        console.info(`${TAG}dryRun print success`);
        abilityDelegator.finishTest('dry run finished!!!', 0, () => { });
    }

    //将suitesArray的嵌套结构展开成三层结构
    analyzeSuitesArray(prefixStack, suiteArray, skipSuiteArray, obj) {
        obj.childSuites.map(suite => {
            if (suite.description != null && suite.description !== '') {
                let prefix = '';
                if (prefixStack.length > 0) {
                    prefix = prefixStack.join('.') + '.' + suite.description;
                } else {
                    prefix = suite.description;
                }
                prefixStack.push(suite.description);
                let temp = {};
                temp[prefix] = [];
                let skipTemp = {};
                skipTemp[prefix] = [];
                suite.specs.map(spec => {
                    let it = { 'itName': spec.description };
                    spec.isSkip ? skipTemp[prefix].push(it) : temp[prefix].push(it);
                });
                suiteArray.push(temp);
                skipSuiteArray.push(skipTemp);
            }
            this.analyzeSuitesArray(prefixStack, suiteArray, skipSuiteArray, suite);
            prefixStack.pop();
        });
    }
    //获取当前测试套下的所有测试用例数量
    getAllChildSuiteNum(suite, specArray) {
        if (suite.specs != null) {
            suite.specs.forEach(spec => specArray.push(spec));
        }
        if (suite.childSuites != null) {
            suite.childSuites.forEach(it => this.getAllChildSuiteNum(it, specArray));
        }
    }

    // Get all top-level suite description names (for main thread to discover suites and distribute)
    getAllTopLevelSuiteDescs() {
        return this.rootSuite.childSuites
            .map(suite => suite.description)
            .filter(desc => desc !== '');
    }

    execute() {
        const configService = this.coreContext.getDefaultService('config');
        console.info(`${TAG} SuiteService.execute: executeMode=${configService.executeMode}, assignedSuites=${JSON.stringify(configService.assignedSuites)}`);
        console.info(`${TAG}  SuiteService.execute ENTER`);
        if (configService.filterValid.length !== 0) {
            this.coreContext.fireEvents('task', 'incorrectFormat');
            return;
        }
        if (configService.filterXdescribe.length !== 0) {
            this.coreContext.fireEvents('task', 'incorrectTestSuiteFormat');
            return;
        }
        if (configService.isRandom() && this.rootSuite.childSuites.length > 0) {
            this.rootSuite.childSuites.sort(function () {
                return +('0.' + (+ new Date() + '').split('').reverse().join('')) > 0.5 ? -1 : 1;
            });
            this.currentRunningSuite = this.rootSuite.childSuites[0];
        }
        console.info(`${TAG} rootSuite:` + JSON.stringify(this.rootSuite));
        let asyncExecute = async () => {
            await this.coreContext.fireEvents('task', 'taskStart');
            console.info(`${TAG}  SuiteService.execute asyncExecute START`);
            // Worker parallel mode: only execute suites assigned to current worker
            if (configService.executeMode === 'worker' && configService.assignedSuites) {
                console.info(`${TAG}  SuiteService.execute dispatch → parallelRun (worker mode)`);
                await this.rootSuite.parallelRun(this.coreContext);
            } else if (configService.executeMode === 'async') {
                console.info(`${TAG}  SuiteService.execute dispatch → asyncParallelRun (async mode)`);
                await this.rootSuite.asyncParallelRun(this.coreContext);
            } else {
                console.info(`${TAG}  SuiteService.execute dispatch → asyncRun (serial mode)`);
                await this.rootSuite.asyncRun(this.coreContext);
            }
            console.info(`${TAG}  SuiteService.execute asyncExecute DONE`);
        };
        asyncExecute().then(async () => {
            await this.coreContext.fireEvents('task', 'taskDone');
        });
    }

    // Collect top-level non-parallelizable describes (including upward propagation)
    // A top-level describe is considered non-parallelizable if it self is marked parallelizable=false,
    // or has any non-parallelizable descendant
    collectTopLevelNonParallelizableSuites(rootSuite, configService) {
        const nonParallelizableTopLevel = [];
        for (const suite of rootSuite.childSuites) {
            const isNonParallelizable = suite.isParallelizable === false ||
                this.hasNonParallelizableDescendant(suite);
            if (isNonParallelizable) {
                nonParallelizableTopLevel.push(suite.description);
            }
        }
        return nonParallelizableTopLevel;
    }

    // Check if suite's descendants have non-parallelizable mark (for upward propagation)
    hasNonParallelizableDescendant(suite) {
        for (const childSuite of suite.childSuites) {
            if (childSuite.isParallelizable === false) {
                return true;
            }
            if (this.hasNonParallelizableDescendant(childSuite)) {
                return true;
            }
        }
        return false;
    }

    // Worker mode: main thread executes non-parallelizable describes after workers complete
    async runSerialPhase(rootSuite, coreContext) {
        const configService = coreContext.getDefaultService('config');
        const specService = coreContext.getDefaultService('spec');
        const nonParallelizableDescs = this.collectTopLevelNonParallelizableSuites(rootSuite, configService);
        const nonParallelizableSuites = rootSuite.childSuites.filter(
            suite => nonParallelizableDescs.indexOf(suite.description) !== -1
        );
        console.info(`${TAG} runSerialPhase: ${nonParallelizableSuites.length} non-parallelizable suites`);
        for (const suite of nonParallelizableSuites) {
            if (configService.isBreakOnError() && specService.getStatus()) {
                console.info(`${TAG} runSerialPhase: breakOnError triggered, stopping`);
                break;
            }
            await suite.asyncRun(coreContext);
        }
    }

    apis() {
        const _this = this;
        return {
            describe: function (desc, optionsOrFunc, func) {
                return _this.describe(desc, optionsOrFunc, func);
            },
            xdescribe: function (desc, func, reason) {
                return _this.xdescribe(desc, func, reason);
            },
            beforeItSpecified: function (itDescs, func) {
                return _this.beforeItSpecified(itDescs, func);
            },
            afterItSpecified: function (itDescs, func) {
                return _this.afterItSpecified(itDescs, func);
            },
            beforeAll: function (func) {
                return _this.beforeAll(func);
            },
            beforeEach: function (func) {
                return _this.beforeEach(func);
            },
            beforeEachIt: function (func) {
                return _this.beforeEachIt(func);
            },
            afterAll: function (func) {
                return _this.afterAll(func);
            },
            afterEach: function (func) {
                return _this.afterEach(func);
            },
            afterEachIt: function (func) {
                return _this.afterEachIt(func);
            }
        };
    }
}

SuiteService.Suite = class {
    constructor(attrs) {
        this.description = attrs.description || '';
        this.childSuites = [];
        this.specs = [];
        this.beforeAll = [];
        this.afterAll = [];
        this.beforeItSpecified = new Map();
        this.afterItSpecified = new Map();
        this.beforeEach = [];
        this.beforeEachIt = [];
        this.afterEach = [];
        this.afterEachIt = [];
        this.duration = 0;
        this.hookError = null;
        this.isSkip = false;
        this.skipReason = '';
        this.isParallelizable = true;
    }

    pushSpec(spec) {
        this.specs.push(spec);
    }

    removeSpec(desc) {
        this.specs = this.specs.filter((item, index) => {
            return item.description !== desc;
        });
    }

    getSpecsNum() {
        return this.specs.length;
    }

    isRun(coreContext) {
        const configService = coreContext.getDefaultService('config');
        const suiteService = coreContext.getDefaultService('suite');
        const specService = coreContext.getDefaultService('spec');
        let breakOnError = configService.isBreakOnError();
        let isError = specService.getStatus();
        return breakOnError && isError;
    }

    async runBeforeItSpecified(beforeItSpecified, specItem) {
        for (const [itNames, hookFunc] of beforeItSpecified) {
            if ((Object.prototype.toString.call(itNames) === '[object Array]' && itNames.includes(specItem.description)) ||
                (Object.prototype.toString.call(itNames) === '[object String]' && itNames === specItem.description)) {
                await Reflect.apply(hookFunc, null, []);
            }
            break;
        }
    }

    async runAfterItSpecified(beforeItSpecified, specItem) {
        for (const [itNames, hookFunc] of beforeItSpecified) {
            if ((Object.prototype.toString.call(itNames) === '[object Array]' && itNames.includes(specItem.description)) ||
                (Object.prototype.toString.call(itNames) === '[object String]' && itNames === specItem.description)) {
                await Reflect.apply(hookFunc, null, []);
            }
            break;
        }
    }

    async handleSpecError(specItem, e, coreContext) {
        const configService = coreContext.getDefaultService('config');
        const specService = coreContext.getDefaultService('spec');
        console.error(`${TAG}stack:${e?.stack}`);
        console.error(`${TAG}stack end`);
        if (configService.enableFailureCapture) {
            const suiteName = this.description;
            const specName = specItem.description;
            try {
                await FailureCaptureService.captureOnFailure(suiteName, specName, e);
            } catch (captureError) {
                console.error(`${TAG}Failed to capture screenshot: ${captureError.message}`);
            }
        }
        if (e instanceof AssertException) {
            specItem.fail = e;
        } else if (e instanceof SkipError) {
            specItem.isSkip = true;
            specItem.skipReason = e.message;
        } else {
            specItem.error = e;
        }
        specService.setStatus(true);
    }

    async runAfterHooks(specItem) {
        try {
            await this.runAfterItSpecified(this.afterItSpecified, specItem);
        } catch (e) {
            if (e) {
                e.message += `, error in afterItSpecified function`;
                specItem.hookError.push(e);
                console.error(`${TAG}stack:${e?.stack}`);
            }
        }
        for (const hookItem of this.afterEach) {
            try {
                await hookItem();
            } catch (e) {
                if (e) {
                    e.message += `, error in afterEach function`;
                    specItem.hookError.push(e);
                    console.error(`${TAG}stack:${e?.stack}`);
                }
            }
        }
        for (const hookItem of this.afterEachIt) {
            try {
                await hookItem();
            } catch (e) {
                if (e) {
                    e.message += `, error in afterEachIt function`;
                    specItem.hookError.push(e);
                    console.error(`${TAG}stack:${e?.stack}`);
                }
            }
        }
    }

    // Runs hook chain for one serial spec.
    async runSerialSpecPhases(specItem, coreContext, specService) {
        try {
            // Re-bind currentRunningSpec before each phase that may invoke expect(),
            // because concurrent suites can overwrite the shared field at their await
            // boundaries. (describe-level concurrency fix)
            specService.setCurrentRunningSpec(specItem);
            await this.runBeforeItSpecified(this.beforeItSpecified, specItem);
            specService.setCurrentRunningSpec(specItem);
            await this.runAsyncHookFunc('beforeEachIt');
            specService.setCurrentRunningSpec(specItem);
            await this.runAsyncHookFunc('beforeEach');
            specService.setCurrentRunningSpec(specItem);
            await specItem.asyncRun(coreContext);
        } catch (e) {
            await this.handleSpecError(specItem, e, coreContext);
        } finally {
            specService.setCurrentRunningSpec(specItem);
            await this.runAfterHooks(specItem);
        }
    }

    // Executes one serial spec with full lifecycle. Returns true if break-on-error.
    async runSerialSpecOnce(specItem, coreContext, specService, suiteService, isAsyncConcurrent) {
        specService.setCurrentRunningSpec(specItem);
        if (suiteService) {
            suiteService.setCurrentRunningSuite(this);
            suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
        }
        specItem._suiteDesc = suiteService ? suiteService.getCurrentRunningSuiteDesc() : this.description;
        // break-on-error mode: if case has problem, return directly, don't execute subsequent it
        let isBreakOnError = this.isRun(coreContext);
        if (isBreakOnError) {
            console.info('break description :' + this.description);
            return true;
        }
        await coreContext.fireEvents('spec', 'specStart', specItem);
        await this.runSerialSpecPhases(specItem, coreContext, specService);
        specItem.setResult();
        specService.setCurrentRunningSpec(specItem);
        if (suiteService) {
            suiteService.setCurrentRunningSuite(this);
            suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
        }
        console.info(`${TAG} asyncRunSpecs:specDone 1`);
        await coreContext.fireEvents('spec', 'specDone', specItem);
        console.info(`${TAG} asyncRunSpecs:specDone end`);
        // In async concurrent mode, do NOT clear currentRunningSpec to null:
        // another concurrent suite's expect() may still read it. Leaving it pointing
        // to the most recent spec avoids null-deref crashes; cross-suite misattribution
        // is an accepted limitation of describe-level concurrency (see experience memory).
        if (!isAsyncConcurrent) {
            specService.setCurrentRunningSpec(null);
        }
        console.info(`${TAG} asyncRunSpecs end`);
        return false;
    }

    // Serial segment: execute non-parallelizable specs in order.
    async runSerialSpecSegment(serialSpecs, coreContext, specService, suiteService, isAsyncConcurrent) {
        // 2. Serial segment: execute all non-parallelizable specs in order
        for (let specItem of serialSpecs) {
            const shouldBreak = await this.runSerialSpecOnce(specItem, coreContext, specService, suiteService, isAsyncConcurrent);
            if (shouldBreak) {
                break;
            }
        }
    }

    async asyncRunSpecs(coreContext) {
        const configService = coreContext.getDefaultService('config');
        // it-level concurrency is enabled in both 'async' and 'worker' modes.
        // In 'worker' mode, the it-level pool runs inside each Worker thread
        // (single isolate per Worker, Promise concurrency pool).
        // In 'serial' mode, all specs run serially regardless of isParallelizable flag.
        const enableItConcurrency = (configService.executeMode === 'async' || configService.executeMode === 'worker');

        // Group specs: concurrent (parallelizable suite + parallelizable spec) vs serial.
        const serialSpecs = [];
        const concurrentSpecs = [];
        for (const specItem of this.specs) {
            if (enableItConcurrency && this.isParallelizable !== false && specItem.isParallelizable !== false) {
                concurrentSpecs.push(specItem);
            } else {
                serialSpecs.push(specItem);
            }
        }

        console.info(`${TAG} asyncRunSpecs: suite=${this.description}, total=${this.specs.length}, serial=${serialSpecs.length}, concurrent=${concurrentSpecs.length}, enableItConcurrency=${enableItConcurrency}, specNames=${JSON.stringify(this.specs.map(s => s.description))}`);

        if (configService.isRandom()) {
            serialSpecs.sort(function () {
                return +('0.' + (+ new Date() + '').split('').reverse().join('')) > 0.5 ? -1 : 1;
            });
            concurrentSpecs.sort(function () {
                return +('0.' + (+ new Date() + '').split('').reverse().join('')) > 0.5 ? -1 : 1;
            });
        }

        const specService = coreContext.getDefaultService('spec');
        const suiteService = coreContext.getDefaultService('suite');
        const isAsyncConcurrent = configService.executeMode === 'async';

        // 1. Concurrent segment: dispatch by executeMode
        // - async:  Promise pool (runConcurrentSpecs)
        // - worker: sub-Worker threads (runConcurrentSpecsViaWorker)
        if (concurrentSpecs.length > 0) {
            if (configService.executeMode === 'worker') {
                await this.runConcurrentSpecsViaWorker(concurrentSpecs, coreContext);
            } else {
                await this.runConcurrentSpecs(concurrentSpecs, coreContext);
            }
        }

        // 2. Serial segment: execute all non-parallelizable specs in order
        await this.runSerialSpecSegment(serialSpecs, coreContext, specService, suiteService, isAsyncConcurrent);
    }

    // Computes it-level pool size: floor(maxConcurrency / suiteLevelConcurrency).
    computeItPoolSize(configService) {
        // Nested concurrency control: suite-level × it-level ≤ maxConcurrency.
        // - async mode: suiteLevelConcurrency = parallelSuitesCount (number of
        //   concurrently running top-level describes)
        // - worker mode: suiteLevelConcurrency = workerNum (each Worker runs its
        //   assigned describes serially, but it-level pool runs inside each Worker)
        let suiteLevelConcurrency;
        if (configService.executeMode === 'worker') {
            suiteLevelConcurrency = configService.workerNum || 1;
        } else {
            suiteLevelConcurrency = configService.parallelSuitesCount || 1;
        }
        const globalMaxConcurrency = configService.maxConcurrency || 8;
        const itPoolSize = Math.max(1, Math.floor(globalMaxConcurrency / suiteLevelConcurrency));
        return { itPoolSize, suiteLevelConcurrency, globalMaxConcurrency };
    }

    // Runs one concurrent spec with full hook chain.
    async runOneConcurrentSpec(specItem, idx, coreContext, specService) {
        console.info(`${TAG} runConcurrentSpecs: launch spec[${idx}] "${specItem.description}"`);
        // break-on-error mode: if case has problem, skip this spec
        let breakOnError = this.isRun(coreContext);
        if (breakOnError) {
            console.info(`${TAG} runConcurrentSpecs: breakOnError, skip spec[${idx}] "${specItem.description}"`);
            return;
        }
        specService.setCurrentRunningSpec(specItem);
        const suiteSvc = coreContext.getDefaultService('suite');
        if (suiteSvc) {
            suiteSvc.setCurrentRunningSuite(this);
            suiteSvc.setCurrentRunningSuiteDesc(suiteSvc.getRootSuite(), this, '');
        }
        specItem._suiteDesc = suiteSvc ? suiteSvc.getCurrentRunningSuiteDesc() : this.description;
        await coreContext.fireEvents('spec', 'specStart', specItem);
        try {
            // Re-bind currentRunningSpec before each phase that may invoke expect().
            // Concurrent specs (whether from it-level or suite-level concurrency) can
            // overwrite the shared currentRunningSpec field at await boundaries.
            specService.setCurrentRunningSpec(specItem);
            await this.runBeforeItSpecified(this.beforeItSpecified, specItem);
            specService.setCurrentRunningSpec(specItem);
            await this.runAsyncHookFunc('beforeEachIt');
            specService.setCurrentRunningSpec(specItem);
            await this.runAsyncHookFunc('beforeEach');
            specService.setCurrentRunningSpec(specItem);
            await specItem.asyncRun(coreContext);
        } catch (e) {
            console.error(`${TAG} runConcurrentSpecs: spec[${idx}] "${specItem.description}" error: ${e?.stack}`);
            await this.handleSpecError(specItem, e, coreContext);
        } finally {
            specService.setCurrentRunningSpec(specItem);
            await this.runAfterHooks(specItem);
        }
        specItem.setResult();
        specService.setCurrentRunningSpec(specItem);
        if (suiteSvc) {
            suiteSvc.setCurrentRunningSuite(this);
            suiteSvc.setCurrentRunningSuiteDesc(suiteSvc.getRootSuite(), this, '');
        }
        await coreContext.fireEvents('spec', 'specDone', specItem);
        // In concurrent mode, do NOT clear currentRunningSpec to null:
        // another concurrent spec's expect() may still read it.
    }

    // Launches one concurrent spec as Promise with settled flag.
    launchConcurrentSpec(specItem, idx, coreContext, specService) {
        console.info(`${TAG} runConcurrentSpecs: LAUNCH spec[${idx}] "${specItem.description}"`);
        const wrapped = this.runOneConcurrentSpec(specItem, idx, coreContext, specService)
            .then(() => {
                console.info(`${TAG} runConcurrentSpecs: spec[${idx}] "${specItem.description}" resolved`);
                wrapped.__settled = true;
            })
            .catch(err => {
                console.info(`${TAG} runConcurrentSpecs: spec[${idx}] "${specItem.description}" rejected: ${err}`);
                wrapped.__settled = true;
            });
        return wrapped;
    }

    // It-level concurrency pool: executes concurrent specs via a Promise.race pool
    // with size = floor(maxConcurrency / suiteLevelConcurrency). Each spec runs the
    // FULL hook chain (beforeItSpecified → beforeEachIt → beforeEach → fn → afterEach
    // → afterEachIt → afterItSpecified), identical to serial execution. currentRunningSpec
    // is re-bound before each await boundary to mitigate cross-spec misattribution.
    async runConcurrentSpecs(concurrentSpecs, coreContext) {
        const configService = coreContext.getDefaultService('config');
        const specService = coreContext.getDefaultService('spec');
        const { itPoolSize, suiteLevelConcurrency, globalMaxConcurrency } = this.computeItPoolSize(configService);

        console.info(`${TAG} runConcurrentSpecs: total=${concurrentSpecs.length}, itPoolSize=${itPoolSize}, suiteLevelConcurrency=${suiteLevelConcurrency}, globalMaxConcurrency=${globalMaxConcurrency}, executeMode=${configService.executeMode}`);

        // Promise.race pool scheduling (same pattern as runConcurrentSuites)
        let index = 0;
        let running = [];
        const total = concurrentSpecs.length;

        while (index < total || running.length > 0) {
            while (running.length < itPoolSize && index < total) {
                const p = this.launchConcurrentSpec(concurrentSpecs[index], index, coreContext, specService);
                index++;
                running.push(p);
            }
            if (running.length > 0) {
                await Promise.race(running);
                running = running.filter(p => !p.__settled);
            }
        }
        console.info(`${TAG} runConcurrentSpecs: all ${total} concurrent specs done`);
    }

    // Computes it-level sub-Worker budget from suiteWorkerCount.
    computeItWorkerBudget(configService) {
        const suiteLevelConcurrency = configService.workerNum || 1;
        const globalMaxConcurrency = configService.maxConcurrency || 8;
        // Budget for it-level sub-Workers running in THIS Worker thread.
        const suiteWorkerCount = configService.suiteWorkerCount || 1;
        let itWorkerBudget;
        if (suiteWorkerCount > 1) {
            // Full-parallel worker mode: several suite-level Workers run
            // concurrently, each dispatching its own it-level sub-Workers.
            // The global maxConcurrency budget is shared across ALL Workers,
            // so each gets an equal share: floor(maxConcurrency / suiteWorkerCount).
            // Without this division each Worker would compute the full budget
            // for itself and total sub-Worker count would reach
            // suiteWorkerCount x maxConcurrency, far exceeding the limit.
            itWorkerBudget = Math.max(1, Math.floor(globalMaxConcurrency / suiteWorkerCount));
        } else {
            // Single Worker / main thread: if this suite is non-parallelizable,
            // it runs on the main thread and only occupies 1 slot at suite level,
            // so it-level sub-Workers can use up to (globalMaxConcurrency - 1) slots.
            // If this suite is parallelizable, it already holds suiteLevelConcurrency
            // slots, so it-level sub-Workers can use
            // (globalMaxConcurrency - suiteLevelConcurrency + 1) slots.
            const suiteSlotsHeld = this.isParallelizable ? suiteLevelConcurrency : 1;
            itWorkerBudget = Math.max(1, globalMaxConcurrency - suiteSlotsHeld + 1);
        }
        return { itWorkerBudget, suiteLevelConcurrency, globalMaxConcurrency, suiteWorkerCount };
    }

    // Merges sub-Worker reportBuffer into parent's.
    async mergeSubWorkerReportBuffer(subReportBuffer, ohReport, idx, specItem) {
        if (ohReport.isParallelWorker) {
            // Parent is a Worker: buffer entries for main thread replay
            for (const entry of subReportBuffer) {
                ohReport.reportBuffer.push(entry);
            }
            console.info(`${TAG} runConcurrentSpecsViaWorker: merged ${subReportBuffer.length} reportBuffer entries from sub-Worker (buffered)`);
        } else {
            // Parent is main thread: replay entries directly to delegator, skip 'taskDone'.
            const replayedCount = await this.replayReportBufferDirectly(subReportBuffer);
            console.info(`${TAG} runConcurrentSpecsViaWorker: replayed ${replayedCount} reportBuffer entries from sub-Worker (direct, taskDone skipped)`);
        }
    }

    // Replay report buffer entries directly to delegator (main thread, taskDone skipped).
    async replayReportBufferDirectly(subReportBuffer) {
        let replayedCount = 0;
        for (const entry of subReportBuffer) {
            if (entry.type === 'taskDone') {
                continue;
            }
            if (entry.messages && Array.isArray(entry.messages)) {
                await this.replayMessages(entry.messages);
                replayedCount++;
            }
        }
        return replayedCount;
    }

    // Replays buffered messages by printing each via SysTestKit.
    async replayMessages(messages) {
        for (const msg of messages) {
            await SysTestKit.print(msg);
        }
    }

    // Handles sub-Worker onmessage: updates spec results, merges reports.
    async handleWorkerOnmessage(e, specItem, idx, specService, ohReport) {
        console.info(`${TAG} runConcurrentSpecsViaWorker: spec[${idx}] "${specItem.description}" ONMESSAGE, summary=${JSON.stringify(e.data?.summary)}`);
        // Sub-Worker only runs this one spec. Derive spec status from summary:
        // - failure > 0  → specItem.fail
        // - error > 0    → specItem.error
        // - ignore > 0   → specItem.isSkip
        const summary = e.data && e.data.summary ? e.data.summary : {};
        if (summary.failure > 0) {
            specItem.fail = new Error(`spec "${specItem.description}" failed in sub-Worker`);
        } else if (summary.error > 0) {
            specItem.error = new Error(`spec "${specItem.description}" errored in sub-Worker`);
        } else if (summary.ignore > 0) {
            specItem.isSkip = true;
            specItem.skipReason = `skipped in sub-Worker`;
        }
        if (summary.failure > 0 || summary.error > 0) {
            specService.setStatus(true);
        }
        // Sync duration from sub-Worker to parent thread's spec/suite.
        // Sub-Worker only runs this one spec, so summary.duration is the spec's
        // actual execution time. Without this, parent thread's suite.duration
        // stays 0 (ReportService.specDone not called on parent), causing
        // getSummary().duration=0 → taskconsuming=0.
        if (summary.duration && summary.duration > 0) {
            specItem.duration = summary.duration;
            this.duration = (this.duration || 0) + summary.duration;
        }
        specItem.setResult();
        // Merge sub-Worker's reportBuffer into parent's reportBuffer
        // so the main thread's replayBufferedReports will replay assertion output.
        const subReportBuffer = e.data && e.data.reportBuffer ? e.data.reportBuffer : [];
        if (ohReport && subReportBuffer.length > 0) {
            await this.mergeSubWorkerReportBuffer(subReportBuffer, ohReport, idx, specItem);
        }
    }

    // Creates and runs a single sub-Worker for one spec.
    async runOneSpecViaWorker(specItem, idx, coreContext, specService, ohReport, itWorkerScriptUrl, abilityDelegatorArguments, suiteDesc) {
        console.info(`${TAG} runConcurrentSpecsViaWorker: launch spec[${idx}] "${specItem.description}" via sub-Worker`);
        const workerName = `parallel_it_worker_${idx}_${specItem.description}`;
        return new Promise((resolve, reject) => {
            const workerInstance = new worker.ThreadWorker(itWorkerScriptUrl, { name: workerName });

            workerInstance.onmessage = async (e) => {
                await this.handleWorkerOnmessage(e, specItem, idx, specService, ohReport);
                resolve(e.data);
                workerInstance.terminate();
            };
            workerInstance.onerror = (e) => {
                console.error(`${TAG} runConcurrentSpecsViaWorker: spec[${idx}] "${specItem.description}" ONERROR: ${JSON.stringify(e)}`);
                specItem.error = e;
                specService.setStatus(true);
                specItem.setResult();
                reject(e);
                workerInstance.terminate();
            };
            workerInstance.onmessageerror = (e) => {
                console.error(`${TAG} runConcurrentSpecsViaWorker: spec[${idx}] "${specItem.description}" ONMESSAGEERROR: ${JSON.stringify(e)}`);
                reject(e);
                workerInstance.terminate();
            };

            workerInstance.postMessage({
                assignedSuites: [suiteDesc],
                assignedSpecs: [specItem.description],
                abilityDelegatorArguments: abilityDelegatorArguments,
                parameters: (abilityDelegatorArguments && abilityDelegatorArguments.parameters) ? abilityDelegatorArguments.parameters : {},
                itWorkerScriptUrl: itWorkerScriptUrl
            });
            console.info(`${TAG} runConcurrentSpecsViaWorker: spec[${idx}] "${specItem.description}" postMessage SENT`);
        });
    }

    // Launches one spec via sub-Worker with settled flag.
    launchWorkerSpec(specItem, idx, coreContext, specService, ohReport, itWorkerScriptUrl, abilityDelegatorArguments, suiteDesc) {
        console.info(`${TAG} runConcurrentSpecsViaWorker: LAUNCH spec[${idx}] "${specItem.description}"`);
        const wrapped = this.runOneSpecViaWorker(specItem, idx, coreContext, specService, ohReport, itWorkerScriptUrl, abilityDelegatorArguments, suiteDesc)
            .then(result => {
                console.info(`${TAG} runConcurrentSpecsViaWorker: spec[${idx}] "${specItem.description}" resolved`);
                wrapped.__settled = true;
                wrapped.__result = result;
            })
            .catch(err => {
                console.info(`${TAG} runConcurrentSpecsViaWorker: spec[${idx}] "${specItem.description}" rejected: ${err}`);
                wrapped.__settled = true;
            });
        return wrapped;
    }

    // Promise.race pool scheduling for sub-Workers.
    async runWorkerSpecPool(concurrentSpecs, coreContext, specService, ohReport, itWorkerScriptUrl, abilityDelegatorArguments, suiteDesc, itWorkerBudget) {
        // Promise.race pool scheduling (same pattern as runConcurrentSpecs)
        let index = 0;
        let running = [];
        const total = concurrentSpecs.length;

        while (index < total || running.length > 0) {
            while (running.length < itWorkerBudget && index < total) {
                const p = this.launchWorkerSpec(
                    concurrentSpecs[index], index, coreContext, specService, ohReport, itWorkerScriptUrl, abilityDelegatorArguments, suiteDesc
                );
                index++;
                running.push(p);
            }
            if (running.length > 0) {
                await Promise.race(running);
                running = running.filter(p => !p.__settled);
            }
        }
    }

    // It-level concurrency via sub-Worker threads (worker mode only).
    // Each concurrent spec runs in its own sub-Worker with assignedSuites=[this.description]
    // and assignedSpecs=[specItem.description]. The sub-Worker re-registers testsuite() and
    // executes only that single spec with the FULL hook chain (beforeAll/beforeEach/afterEach/afterAll),
    // identical to serial execution.
    //
    // Concurrency budget: itWorkerBudget = maxConcurrency - workerNum + 1
    //   (reserve suite-level Workers, give the rest to it-level sub-Workers)
    async runConcurrentSpecsViaWorker(concurrentSpecs, coreContext) {
        const configService = coreContext.getDefaultService('config');
        const specService = coreContext.getDefaultService('spec');
        // ohReport 的 id 是 'report'（非 'default'），getDefaultService('report') 返回的是
        // 默认 ReportService（id='default'），它没有 isParallelWorker/reportBuffer 字段。
        // 必须通过 getServices('report')['report'] 拿到 OhReport 实例。
        const reportServices = coreContext.getServices('report');
        const ohReport = reportServices ? reportServices.report : null;

        const { itWorkerBudget, suiteLevelConcurrency, globalMaxConcurrency, suiteWorkerCount } = this.computeItWorkerBudget(configService);

        const itWorkerScriptUrl = configService.itWorkerScriptUrl;
        const abilityDelegatorArguments = ohReport && ohReport.abilityDelegatorArguments ? ohReport.abilityDelegatorArguments : null;
        const suiteDesc = this.description;

        console.info(`${TAG} runConcurrentSpecsViaWorker: suite=${suiteDesc}, total=${concurrentSpecs.length}, itWorkerBudget=${itWorkerBudget}, suiteLevelConcurrency=${suiteLevelConcurrency}, suiteWorkerCount=${suiteWorkerCount}, globalMaxConcurrency=${globalMaxConcurrency}, itWorkerScriptUrl=${itWorkerScriptUrl}`);

        if (!itWorkerScriptUrl) {
            console.error(`${TAG} runConcurrentSpecsViaWorker: itWorkerScriptUrl is null, falling back to async Promise pool`);
            // Defensive fallback: use async Promise pool if sub-Worker script URL missing
            await this.runConcurrentSpecs(concurrentSpecs, coreContext);
            return;
        }

        // NOTE: We do NOT fire specStart/specDone on the parent Worker's OhReport here.
        // The sub-Worker fires its own specStart/specDone (buffered in its reportBuffer),
        // and we merge those buffer entries into the parent's reportBuffer below. This
        // avoids double-reporting. We only update specItem.fail/error/isSkip so that the
        // parent Worker's getSummary() (which traverses suite.specs) counts correctly.

        await this.runWorkerSpecPool(
            concurrentSpecs, coreContext, specService, ohReport, itWorkerScriptUrl, abilityDelegatorArguments, suiteDesc, itWorkerBudget
        );

        console.info(`${TAG} runConcurrentSpecsViaWorker: all ${concurrentSpecs.length} concurrent specs done`);
    }

    async asyncRunChildSuites(coreContext) {
        let beforeEachItSize = this.beforeEachIt.length;
        let afterEachItSize = this.afterEachIt.length;
        for (let i = 0; i < this.childSuites.length; i++) {
            // 遇错即停模式, 发现用例有问题，直接返回，不在执行后面的description
            for (let j = 1; j <= beforeEachItSize; j++) {
                this.childSuites[i].beforeEachIt.splice(0, 0, this.beforeEachIt[beforeEachItSize - j]);
            }
            for (let j = 0; j < afterEachItSize; j++) {
                this.childSuites[i].afterEachIt.push(this.afterEachIt[j]);
            }
            let isBreakOnError = this.isRun(coreContext);
            if (isBreakOnError) {
                console.info(`${TAG}break description : ${this.description}`);
                break;
            }
            await this.childSuites[i].asyncRun(coreContext);
        }
    }

    // Runs beforeAll, specs, childSuites, afterAll.
    async runSuiteHooksAndBody(coreContext, suiteService, specService, isWorkerThread) {
        // beforeAll/afterAll 应在主线程执行一次，Worker 线程跳过（避免每个 Worker 重复执行）
        if (!isWorkerThread) {
            try {
                await this.runAsyncHookFunc('beforeAll');
            } catch (error) {
                console.error(`${TAG}${error?.stack}`);
                this.hookError = error;
            }
        } else {
            console.info(`${TAG}  asyncRun SKIP beforeAll (worker thread) suite "${this.description}"`);
        }

        if (this.hookError !== null) {
            specService.setStatus(true);
            await suiteService.setSuiteResults(this, this.hookError, coreContext);
        }

        if (this.specs.length > 0 && this.hookError === null) {
            await this.asyncRunSpecs(coreContext);
        }

        if (this.childSuites.length > 0 && this.hookError === null) {
            await this.asyncRunChildSuites(coreContext);
        }

        if (!isWorkerThread) {
            try {
                await this.runAsyncHookFunc('afterAll');
            } catch (error) {
                console.error(`${TAG}${error?.stack}`);
                this.hookError = error;
                specService.setStatus(true);
            }
        } else {
            console.info(`${TAG}  asyncRun SKIP afterAll (worker thread) suite "${this.description}"`);
        }
    }

    async asyncRun(coreContext) {
        const suiteService = coreContext.getDefaultService('suite');
        const specService = coreContext.getDefaultService('spec');

        console.info(`${TAG}  asyncRun ENTER suite "${this.description}", specs=${this.specs.length}, childSuites=${this.childSuites.length}`);

        suiteService.setCurrentRunningSuite(this);
        suiteService.suitesStack.push(this);
        const hasContent = this.specs.length > 0 || this.childSuites.length > 0;
        if (this.description !== '' && hasContent) {
            suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
            await coreContext.fireEvents('suite', 'suiteStart', this);
        }

        const isWorkerThread = SysTestKit.workerPort !== null && SysTestKit.workerPort !== undefined;
        await this.runSuiteHooksAndBody(coreContext, suiteService, specService, isWorkerThread);

        if (this.description !== '' && hasContent) {
            suiteService.setCurrentRunningSuite(this);
            suiteService.setCurrentRunningSuiteDesc(suiteService.getRootSuite(), this, '');
            await coreContext.fireEvents('suite', 'suiteDone', this);
            let childSuite = suiteService.suitesStack.pop();
            let currentRunningSuite = suiteService.suitesStack.pop();
            suiteService.setCurrentRunningSuite(currentRunningSuite);
            suiteService.suitesStack.push(currentRunningSuite);
        }
        console.info(`${TAG}  asyncRun EXIT suite "${this.description}"`);
    }

    async runAsyncHookFunc(hookName) {
        for (const hookItem of this[hookName]) {
            try {
                await hookItem();
            } catch (error) {
                error['message'] += `, error in ${hookName} function`;
                throw error;
            }

        }
    }

    // Worker parallel mode: execute assignedSuites after filtering, in order
    async parallelRun(coreContext) {
        const configService = coreContext.getDefaultService('config');
        const specService = coreContext.getDefaultService('spec');
        const assignedSuites = configService.assignedSuites;

        console.info(`${TAG}  parallelRun ENTER, childSuites=${this.childSuites.length}, assignedSuites=${JSON.stringify(assignedSuites)}`);

        // Filter: only keep suites assigned to current worker
        const filteredSuites = this.childSuites.filter(
            suite => assignedSuites.indexOf(suite.description) !== -1
        );

        console.info(`${TAG} parallelRun: assigned ${filteredSuites.length} suites, names: ${JSON.stringify(filteredSuites.map(s => s.description))}`);

        for (const suite of filteredSuites) {
            // break-on-error mode
            if (configService.isBreakOnError() && specService.getStatus()) {
                console.info(`${TAG} parallelRun: breakOnError triggered, stopping`);
                break;
            }
            console.info(`${TAG}  parallelRun suite "${suite.description}" START`);
            await suite.asyncRun(coreContext);
            console.info(`${TAG}  parallelRun suite "${suite.description}" DONE`);
        }
        console.info(`${TAG}  parallelRun EXIT`);
    }

    // async execution mode: Promise concurrency pool executes parallelSuites, non-parallelizable segment executes nonParallelizableSuites
    async asyncParallelRun(coreContext) {
        const configService = coreContext.getDefaultService('config');
        const specService = coreContext.getDefaultService('spec');
        const suiteService = coreContext.getDefaultService('suite');
        const maxConcurrency = configService.maxConcurrency || 8;

        console.info(`${TAG}  asyncParallelRun ENTER, childSuites=${this.childSuites.length}, maxConcurrency=${maxConcurrency}`);

        // Collect top-level non-parallelizable describes (including upward propagation)
        const nonParallelizableDescs = suiteService.collectTopLevelNonParallelizableSuites(this, configService);
        console.info(`${TAG}  asyncParallelRun nonParallelizableDescs=${JSON.stringify(nonParallelizableDescs)}`);

        // Separate concurrent segment and non-parallelizable segment
        const parallelSuites = this.childSuites.filter(
            suite => nonParallelizableDescs.indexOf(suite.description) === -1
        );
        const nonParallelizableSuites = this.childSuites.filter(
            suite => nonParallelizableDescs.indexOf(suite.description) !== -1
        );

        console.info(`${TAG} asyncParallelRun: parallel=${parallelSuites.length}, nonParallelizable=${nonParallelizableSuites.length}, maxConcurrency=${maxConcurrency}`);

        // Record suite-level concurrency count so that runConcurrentSpecs can compute
        // the it-level pool size as floor(maxConcurrency / parallelSuitesCount).
        configService.parallelSuitesCount = parallelSuites.length;

        // Concurrency pool executes parallelSuites
        console.info(`${TAG}  asyncParallelRun → runConcurrentSuites START`);
        await this.runConcurrentSuites(parallelSuites, maxConcurrency, coreContext);
        console.info(`${TAG}  asyncParallelRun → runConcurrentSuites DONE`);

        // Non-parallelizable segment executes nonParallelizableSuites
        for (const suite of nonParallelizableSuites) {
            if (configService.isBreakOnError() && specService.getStatus()) {
                console.info(`${TAG} asyncParallelRun: breakOnError triggered, skip remaining non-parallelizable suites`);
                break;
            }
            console.info(`${TAG} asyncParallelRun: non-parallelizable suite "${suite.description}" start`);
            console.info(`${TAG}  asyncParallelRun non-parallelizable suite "${suite.description}" START`);
            await suite.asyncRun(coreContext);
            console.info(`${TAG}  asyncParallelRun non-parallelizable suite "${suite.description}" DONE`);
            console.info(`${TAG} asyncParallelRun: non-parallelizable suite "${suite.description}" done`);
        }
        console.info(`${TAG}  asyncParallelRun EXIT`);
    }

    // Concurrency pool scheduling: limit the number of simultaneously pending Promises to maxConcurrency
    async runConcurrentSuites(suites, maxConcurrency, coreContext) {
        const total = suites.length;
        console.info(`${TAG} runConcurrentSuites: total=${total}, maxConcurrency=${maxConcurrency}`);
        console.info(`${TAG}  runConcurrentSuites ENTER, total=${total}, maxConcurrency=${maxConcurrency}`);

        // Wrap each suite as a Promise with __settled flag
        const runOne = (suite, idx) => {
            console.info(`${TAG} runConcurrentSuites: launch suite[${idx}] "${suite.description}"`);
            console.info(`${TAG}  runConcurrentSuites LAUNCH suite[${idx}] "${suite.description}"`);
            const wrapped = suite.asyncRun(coreContext)
                .then(() => {
                    console.info(`${TAG} runConcurrentSuites: suite[${idx}] "${suite.description}" resolved`);
                    console.info(`${TAG}  runConcurrentSuites RESOLVED suite[${idx}] "${suite.description}"`);
                    wrapped.__settled = true;
                })
                .catch(err => {
                    console.info(`${TAG} runConcurrentSuites: suite[${idx}] "${suite.description}" rejected: ${err}`);
                    console.info(`${TAG}  runConcurrentSuites REJECTED suite[${idx}] "${suite.description}" err=${err}`);
                    wrapped.__settled = true;
                });
            return wrapped;
        };

        let index = 0;
        let running = [];

        while (index < total || running.length > 0) {
            // Fill concurrency pool: as long as there are free slots and pending suites, launch new Promises
            while (running.length < maxConcurrency && index < total) {
                const p = runOne(suites[index], index);
                index++;
                running.push(p);
            }
            console.info(`${TAG}  runConcurrentSuites WAITING, running=${running.length}, launched=${index}/${total}`);
            // Wait for any Promise to complete
            if (running.length > 0) {
                await Promise.race(running);
                // Remove completed Promises
                running = running.filter(p => !p.__settled);
                console.info(`${TAG}  runConcurrentSuites RACE DONE, remaining running=${running.length}`);
            }
        }
        console.info(`${TAG} runConcurrentSuites: all ${total} suites done`);
        console.info(`${TAG}  runConcurrentSuites EXIT`);
    }
};

class SpecService {
    constructor(attr) {
        this.id = attr.id;
        this.totalTest = 0;
        this.hasError = false;
        this.skipSpecNum = 0;
        this.isSkipSpec = false;
        this.specSkipReason = '';
    }

    init(coreContext) {
        this.coreContext = coreContext;
    }

    setCurrentRunningSpec(spec) {
        this.currentRunningSpec = spec;
    }

    setStatus(obj) {
        this.hasError = obj;
    }

    getStatus() {
        return this.hasError;
    }

    getTestTotal() {
        return this.totalTest;
    }

    getCurrentRunningSpec() {
        return this.currentRunningSpec;
    }


    getSkipSpecNum() {
        return this.skipSpecNum;
    }

    initSpecService() {
        this.isSkipSpec = false;
        this.specSkipReason = '';
    }

    shouldSkipItForWorkerMode(desc, configService, suiteService) {
        // Worker parallel mode: skip it registration outside assignedSuites (not counted, not executed)
        if (configService.executeMode === 'worker' && configService.assignedSuites && configService.assignedSuites.length > 0) {
            const currentSuiteDesc = suiteService.getCurrentRunningSuite().description;
            if (configService.assignedSuites.indexOf(currentSuiteDesc) === -1) {
                console.info(`${TAG}worker mode: skip it ${desc} (suite ${currentSuiteDesc} not assigned)`);
                console.info(`${TAG}  it SKIP "${desc}" (suite "${currentSuiteDesc}" not in assignedSuites)`);
                return true;
            }
            console.info(`${TAG}  it REGISTER "${desc}" (suite "${currentSuiteDesc}" assigned)`);
        }
        // It-level sub-worker mode: only register the assigned spec (others skipped)
        if (configService.assignedSpecs && configService.assignedSpecs.length > 0) {
            if (configService.assignedSpecs.indexOf(desc) === -1) {
                console.info(`${TAG} it sub-worker mode: skip it ${desc} (not in assignedSpecs)`);
                return true;
            }
            console.info(`${TAG}  it REGISTER "${desc}" (assignedSpecs match)`);
        }
        return false;
    }

    resolveItParameters(arg4, arg5) {
        // Parameter disambiguation:
        //   it(name, attr, fn, timeout: number, tag?: string)  → historical signature
        //   it(name, attr, fn, opt: ItOptions)                 → new signature with parallelizable flag
        let timeout = undefined;
        let tag = undefined;
         // Default parallelizable: true. Unmarked its participate in concurrency
        // (async/worker modes); explicit parallelizable:false opts out.
        let isParallelizable = true;
        if (typeof arg4 === 'number') {
            timeout = arg4;
            tag = arg5;
        } else if (typeof arg4 === 'object' && arg4 !== null) {
            timeout = arg4.timeout;
            tag = arg4.tag;
            isParallelizable = arg4.parallelizable !== false;
        }
        return { timeout, tag, isParallelizable };
    }

    resolveSpecParallelizable(desc, isParallelizable, suiteService) {
        // Downward propagation: a suite-level parallelizable:false declaration
        // constrains ALL nested content, not just suite-level distribution.
        // Any spec registered inside a non-parallelizable suite (at any
        // nesting depth, via suitesStack) is forced serial — its grouping in
        // asyncRunSpecs then lands in serialSpecs, so a non-parallelizable
        // describe runs its inner its sequentially (suite mark wins over the
        // spec-level default/explicit flag).
        for (const openSuite of suiteService.suitesStack) {
            if (openSuite.isParallelizable === false) {
                if (isParallelizable) {
                    console.info(`${TAG} it "${desc}" forced serial (inside non-parallelizable suite "${openSuite.description}")`);
                }
                isParallelizable = false;
                break;
            }
        }
        return isParallelizable;
    }

    registerSpec(desc, filter, func, timeout, isParallelizable, configService, suiteService) {
        let processedFunc = processFunc(this.coreContext, func, timeout);
        const spec = new SpecService.Spec({ description: desc, fi: filter, fn: processedFunc, isParallelizable: isParallelizable });
        if (this.isSkipSpec) {
            spec.isSkip = true;
            spec.skipReason = this.specSkipReason;
        }
        this.initSpecService();
        if (configService.runSkipped === 'skipped' && !spec.isSkip) {
            console.info(`${TAG} runSkipped is skipped , just run xit, don't run it: ${spec.description}`);
            return;
        }
        if (suiteService.getCurrentRunningSuite().isSkip && !spec.isSkip) {
            configService.filterXdescribe.push(suiteService.getCurrentRunningSuite().description);
        }
        if (typeof this.coreContext.getServices('dataDriver') !== 'undefined' && configService.dryRun !== 'true') {
            let specStress = this.coreContext.getServices('dataDriver').dataDriver.getSpecStress(desc);
            for (let i = 1; i < specStress; i++) {
                this.totalTest++;
                suiteService.getCurrentRunningSuite().pushSpec(spec);
            }
        }
        // dryRun mode doesn't count stress test duplicate data
        if (configService.dryRun !== 'true') {
            let stress = configService.getStress(); // CLI-configured stress test
            console.info(`${TAG}stress length : ${stress}`);
            for (let i = 1; i < stress; i++) {
                this.totalTest++;
                suiteService.getCurrentRunningSuite().pushSpec(spec);
            }
        }
        this.totalTest++;
        suiteService.getCurrentRunningSuite().pushSpec(spec);
    }

    it(desc, filter, func, arg4, arg5) {
        const suiteService = this.coreContext.getDefaultService('suite');
        const configService = this.coreContext.getDefaultService('config');
        if (this.shouldSkipItForWorkerMode(desc, configService, suiteService)) {
            return;
        }
        const { timeout, tag, isParallelizable } = this.resolveItParameters(arg4, arg5);
        const finalIsParallelizable = this.resolveSpecParallelizable(desc, isParallelizable, suiteService);
        let isFilter = new NestFilter().filterNestName(suiteService.targetSuiteArray, suiteService.targetSpecArray, suiteService.suitesStack, desc);

        if (configService.testTag.length > 0 && configService.filterWithTestTag(tag)) {
            console.info(`${TAG} filter it by tag:${desc}`);
            this.initSpecService();
            return;
        }
        if (configService.filterWithNest(desc, filter)) {
            console.info(`${TAG}filter it :${desc}`);
            this.initSpecService();
            return;
        }
        if (configService.filterDesc(suiteService.currentRunningSuite.description, desc, filter, this.coreContext) && isFilter && !suiteService.fullRun) {
            console.info(`${TAG}filter it :${desc}`);
            this.initSpecService();
        } else {
            this.registerSpec(desc, filter, func, timeout, finalIsParallelizable, configService, suiteService);
        }
    }

    xit(desc, filter, func, reason) {
        const configService = this.coreContext.getDefaultService('config');
        const suiteService = this.coreContext.getDefaultService('suite');
        if (!configService.skipMessage && configService.runSkipped !== 'all') {
            if (configService.runSkipped != null && configService.runSkipped !== '') {
                let finalDesc = '';
                suiteService.suitesStack.map(suite => {
                    finalDesc = finalDesc + '.' + suite.description;
                });
                finalDesc = (finalDesc + '#' + desc).substring(2);
                if (configService.checkIfSpecInSkipRun(finalDesc)) {
                    console.info(`${TAG} runSkipped spec: ${desc}`);
                } else {
                    console.info(reason == null ? `${TAG} skip spec: ${desc}` : `${TAG} skip spec: ${desc}, and the reason is ${reason}`);
                    return;
                }
            } else {
                console.info(reason == null ? `${TAG} skip spec: ${desc}` : `${TAG} skip spec: ${desc}, and the reason is ${reason}`);
                return;
            }
        }
        this.skipSpecNum++;
        this.isSkipSpec = true;
        this.specSkipReason = reason;
        this.it(desc, filter, func);
    }

    apis() {
        const _this = this;
        return {
            it: function (desc, filter, func, arg4, arg5) {
                return _this.it(desc, filter, func, arg4, arg5);
            },
            xit: function (desc, filter, func, reason) {
                return _this.xit(desc, filter, func, reason);
            }
        };
    }
}

SpecService.Spec = class {
    constructor(attrs) {
        this.description = attrs.description || '';
        this.fi = attrs.fi;
        this.fn = attrs.fn || function () {
        };
        this.fail = undefined;
        this.error = undefined;
        this.hookError = [];
        this.pass = false;
        this.duration = 0;
        this.startTime = 0;
        this.isExecuted = false; // 当前用例是否执行
        this.isSkip = false;
        this.skipReason = '';
        this.expectMsg = '';
        this.isParallelizable = attrs.isParallelizable !== undefined ? attrs.isParallelizable : true;
    }

    setResult() {
        if (this.isSkip) {
            this.pass = false;
            return;
        }
        if (this.fail) {
            this.pass = false;
        } else {
            this.pass = true;
        }
    }

    async asyncRun(coreContext) {
        const dataDriver = coreContext.getServices('dataDriver');
        if (typeof dataDriver === 'undefined') {
            await this.fn();
        } else {
            const suiteParams = dataDriver.dataDriver.getSuiteParams();
            const specParams = dataDriver.dataDriver.getSpecParams();
            console.info(`[suite params] ${JSON.stringify(suiteParams)}`);
            console.info(`[spec params] ${JSON.stringify(specParams)}`);
            if (this.fn.length === 0) {
                await this.fn();
            } else if (specParams.length === 0) {
                await this.fn(suiteParams);
            } else {
                for (const paramItem of specParams) {
                    await this.fn(Object.assign({}, paramItem, suiteParams));
                }
            }
        }

        this.isExecuted = true;
    }

    filterCheck(coreContext) {
        const specService = coreContext.getDefaultService('spec');
        specService.setCurrentRunningSpec(this);
        return true;
    }
};

class ExpectService {
    constructor(attr) {
        this.id = attr.id;
        this.matchers = {};
        this.customMatchers = [];
    }

    expect(actualValue) {
        return this.wrapMatchers(actualValue);
    }

    init(coreContext) {
        this.coreContext = coreContext;
        this.addMatchers(this.basicMatchers());
    }

    addMatchers(matchers) {

        for (const [matcherName, matcher] of Object.entries(matchers)) {
            if (Object.prototype.hasOwnProperty.call(matchers, matcherName)) {
                this.matchers[matcherName] = matcher;
            }
        }
    }

    removeMatchers(customAssertionName) {
        if (customAssertionName === 'all') {
            for (const [matcherName, matcher] of Object.entries(this.matchers)) {
                this.matchers[matcherName] = this.customMatchers.includes(matcherName)
                    ? (() => {throw new Error(`${matcherName} is unregistered`)}) : undefined;
            }
        } else {
            this.matchers[customAssertionName] = () => {
                throw new Error(`${customAssertionName} is unregistered`);
            };
        }
    }

    basicMatchers() {
        return {
            assertTrue: assertTrueFun,
            assertEqual: assertEqualFun,
            assertThrow: assertThrowFun
        };
    }

    initWrapMatchers(currentRunningSpec) {
        return {
            // 翻转标识
            isNot: false,
            // 翻转方法
            not: function () {
                this.isNot = true;
                return this;
            },
            message: function (msg) {
                currentRunningSpec.expectMsg = msg;
                console.info(`${TAG} msg: ${msg}`);
                return this;
            }
        };

    }

    handleWithAssertPromise(_this, wrappedMatchers, matcherName, actualValue, currentRunningSpec, currentRunningSuite) {
        const specService = _this.coreContext.getDefaultService('spec');
        const suiteService = _this.coreContext.getDefaultService('suite');
        wrappedMatchers[matcherName] = async function (...args) {
            await _this.matchers[matcherName](actualValue, args).then(function (result) {
                if (wrappedMatchers.isNot) {
                    result.pass = !result.pass;
                }
                result.actualValue = actualValue;
                result.checkFunc = matcherName;
                if (!result.pass) {
                    // Only set hookError if there's no current spec (hook context).
                    // Do NOT set spec.fail here — the thrown assertError will be caught
                    // by asyncRunSpecs/run catch block, which sets specItem.fail on the
                    // CORRECT spec. Setting spec.fail here would write to whatever
                    // currentRunningSpec points to, which under describe-level concurrency
                    // may be a different suite's spec, causing pass/fail misattribution.
                    ExpectService.throwAssertFailure(result, specService, suiteService, currentRunningSuite);
                }
            });
        };
    }

    // Build and throw the AssertException, setting hookError when no current spec exists.
    static throwAssertFailure(result, specService, suiteService, currentRunningSuite) {
        const assertError = new AssertException(result.message);
        const spec = specService.getCurrentRunningSpec();
        if (!spec) {
            const suite = suiteService.getCurrentRunningSuite() || currentRunningSuite;
            suite.hookError = assertError;
        }
        throw assertError;
    }

    handleWithoutAssertPromise(_this, wrappedMatchers, matcherName, actualValue, currentRunningSpec, currentRunningSuite) {
        const specService = _this.coreContext.getDefaultService('spec');
        const suiteService = _this.coreContext.getDefaultService('suite');
        wrappedMatchers[matcherName] = function (...args) {
            const result = _this.customMatchers.includes(matcherName)
                ? _this.matchers[matcherName](actualValue, args[0]) : _this.matchers[matcherName](actualValue, args);
            if (wrappedMatchers.isNot) {
                result.pass = !result.pass;
                result.message = LogExpectError.getErrorMsg(matcherName, actualValue, args[0], result.message);
            }
            result.actualValue = actualValue;
            result.checkFunc = matcherName;
            if (!result.pass) {
                const assertError = new AssertException(result.message);
                // Only set hookError if there's no current spec (hook context).
                // Do NOT set spec.fail here — the thrown assertError will be caught
                // by asyncRunSpecs/run catch block, which sets specItem.fail on the
                // CORRECT spec. Setting spec.fail here would write to whatever
                // currentRunningSpec points to, which under describe-level concurrency
                // may be a different suite's spec, causing pass/fail misattribution.
                const spec = specService.getCurrentRunningSpec();
                if (!spec) {
                    const suite = suiteService.getCurrentRunningSuite() || currentRunningSuite;
                    suite.hookError = assertError;
                }
                throw assertError;
            }
        };
    }

    addAssert(wrappedMatchers, matcherName, actualValue) {
        const _this = this;
        const specService = _this.coreContext.getDefaultService('spec');
        const currentRunningSpec = specService.getCurrentRunningSpec();
        const currentRunningSuite = _this.coreContext.getDefaultService('suite').getCurrentRunningSuite();
        if (matcherName.search('assertPromise') === 0) {
            this.handleWithAssertPromise(_this, wrappedMatchers, matcherName, actualValue, currentRunningSpec, currentRunningSuite);
        } else {
            this.handleWithoutAssertPromise(_this, wrappedMatchers, matcherName, actualValue, currentRunningSpec, currentRunningSuite);
        }
    }

    wrapMatchers(actualValue) {
        const _this = this;
        const specService = _this.coreContext.getDefaultService('spec');
        const currentRunningSpec = specService.getCurrentRunningSpec();
        const wrappedMatchers = this.initWrapMatchers(currentRunningSpec);
        
        for (const [matcherName, matcher] of Object.entries(this.matchers)) {
            let result = Object.prototype.hasOwnProperty.call(this.matchers, matcherName);
            if (!result) {
                continue;
            }
            this.addAssert(wrappedMatchers, matcherName, actualValue);
        }
        return wrappedMatchers;
    }

    apis() {
        const _this = this;
        return {
            expect: function (actualValue) {
                return _this.expect(actualValue);
            }
        };
    }
}

class ReportService {
    constructor(attr) {
        this.id = attr.id;
    }

    init(coreContext) {
        this.coreContext = coreContext;
        this.specService = this.coreContext.getDefaultService('spec');
        this.suiteService = this.coreContext.getDefaultService('suite');
        this.duration = 0;
    }

    taskStart() {
        console.info(`${TAG}[start] start run suites`);
    }

    async suiteStart(suiteItem) {
        const suite = suiteItem || this.suiteService.getCurrentRunningSuite();
        console.info(`${TAG}[suite start]${suite.description}`);
    }

    async specStart(specItem) {
        const spec = specItem || this.specService.currentRunningSpec;
        console.info(`${TAG}start running case '${spec.description}'`);
        this.index = this.index + 1;
        spec.startTime = await SysTestKit.getRealTime();
    }

    async specDone(specItem) {
        let msg = '';
        const spec = specItem || this.specService.currentRunningSpec;
        let suite = this.suiteService.currentRunningSuite;
        spec.duration = await SysTestKit.getRealTime() - spec.startTime;
        suite.duration += spec.duration;
        if (spec.error) {
            this.formatPrint('error', spec.description + ' ; consuming ' + spec.duration + 'ms');
            this.formatPrint('errorDetail', spec.error);
        } else if (spec.fail) {
            this.formatPrint('fail', spec.description + ' ; consuming ' + spec.duration + 'ms');
            this.formatPrint('failDetail', spec.fail?.message);
        } else {
            this.formatPrint('pass', spec.description + ' ; consuming ' + spec.duration + 'ms');
        }
        if (spec.hookError && spec.hookError.length > 0) {
            for (const hookErr of spec.hookError) {
                this.formatPrint('hookError', hookErr?.message);
            }
        }
        this.formatPrint(spec.error, msg);
    }

    suiteDone(suiteItem) {
        let suite = suiteItem || this.suiteService.currentRunningSuite;
        let message = suite.hookError ? `, ${suite.hookError?.message}` : '';
        console.info(`[suite end] ${suite.description} consuming ${suite.duration} ms${message}`);
    }

    taskDone() {
        let msg = '';
        let summary = this.suiteService.getSummary();
        msg = 'total cases:' + summary.total + ';failure ' + summary.failure + ',' + 'error ' + summary.error;
        msg += ',pass ' + summary.pass + '; consuming ' + summary.duration + 'ms';
        console.info(`${TAG}${msg}`);
        console.info(`${TAG}[end] run suites end`);
    }

    incorrectFormat() {
        if (this.coreContext.getDefaultService('config').filterValid.length !== 0) {
            this.coreContext.getDefaultService('config').filterValid.forEach(function (item) {
                console.info(`${TAG}this param ${item} is invalid`);
            });
        }
    }

    incorrectTestSuiteFormat() {
        if (this.coreContext.getDefaultService('config').filterXdescribe.length !== 0) {
            this.coreContext.getDefaultService('config').filterXdescribe.forEach(function (item) {
                console.info(`${TAG}xdescribe: ${item} should not contain it`);
            });
        }
    }

    formatPrint(type, msg) {
        switch (type) {
            case 'pass':
                console.info(`${TAG}[pass]${msg}`);
                break;
            case 'fail':
                console.info(`${TAG}[fail]${msg}`);
                break;
            case 'failDetail':
                console.info(`${TAG}[failDetail]${msg}`);
                break;
            case 'error':
                console.info(`${TAG}[error]${msg}`);
                break;
            case 'errorDetail':
                console.info(`${TAG}[errorDetail]${msg}`);
                break;
            case 'hookError':
                console.info(`${TAG}[hookError]${msg}`);
                break;
        }
    }

    sleep(numberMillis) {
        var now = new Date();
        var exitTime = now.getTime() + numberMillis;
        while (true) {
            now = new Date();
            if (now.getTime() > exitTime) {
                return;
            }
        }
    }
}

export {
    SuiteService,
    SpecService,
    ExpectService,
    ReportService
};
