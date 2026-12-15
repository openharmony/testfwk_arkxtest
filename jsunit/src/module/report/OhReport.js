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

import SysTestKit from '../kit/SysTestKit';
import { collectCoverageData } from '../coverage/coverageCollect';
import { TAG, PrintTag } from '../../Constant';

class OhReport {
  constructor(attr) {
    this.delegator = attr.delegator;
    this.abilityDelegatorArguments = attr.abilityDelegatorArguments;
    this.id = 'report';
    this.index = 0;
    this.duration = 0;
    this.currentThreadName = 'mainThread';
    // Parallel worker buffering (merged from source)
    this.isParallelWorker = false;
    this.reportBuffer = []; // [{type, suiteDesc, specIndex, messages, result, duration, skipReason}, ...]
  }

  init(coreContext) {
    this.coreContext = coreContext;
    this.suiteService = this.coreContext.getDefaultService('suite');
    this.specService = this.coreContext.getDefaultService('spec');
    if (SysTestKit.workerPort !== null) {
      this.currentThreadName = SysTestKit.workerPort.name;
    }
  }

  // Main thread explicitly calls this to enable parallel buffering mode
  setParallelMode(enabled) {
    this.isParallelWorker = enabled;
    if (enabled) {
        this.reportBuffer = [];
        this.index = 0; // reset sequence number
        console.info(`${TAG}  OhReport.setParallelMode(true), reportBuffer initialized`);
    } else {
        console.info(`${TAG}  OhReport.setParallelMode(false)`);
    }
  }

  taskStart() {
  }

  async taskDone() {
    let summary = this.suiteService.getSummary();
    if (this.abilityDelegatorArguments !== null) {
      this.taskDoneTime = new Date().getTime();
      const configService = this.coreContext.getDefaultService('config');
      if (configService['coverage'] === 'true') {
        await collectCoverageData();
      }
      let message = this.buildTaskDoneMessage(summary);
      console.info(`${message}`);
      if (this.isParallelWorker) {
        // Parallel worker mode: buffer summary message, don't print directly, wait for main thread to replay in order
        console.info(`${TAG}  OhReport.taskDone BUFFER (parallel worker), reportBuffer.length=${this.reportBuffer.length + 1}`);
        this.reportBuffer.push({ type: 'taskDone', messages: [message] });
      } else {
        console.info(`${TAG}  OhReport.taskDone PRINT (direct)`);
        await SysTestKit.print(message);
      }
    }
    if (SysTestKit.workerPort === null || SysTestKit.workerPort === undefined) {
      // Main thread execution complete, finish task.
      console.info(`${TAG}report print success`);
      console.info(`${TAG}  OhReport.taskDone MAIN THREAD → finishTest`);
      this.delegator.finishTest('your test finished!!!', 0, () => { });
    } else {
      // Worker thread execution complete, send data to main thread.
      this.sendWorkerResults(summary);
    }
  }

  // Builds the taskDone summary message string.
  buildTaskDoneMessage(summary) {
    const specService = this.coreContext.getDefaultService('spec');
    let message = '\n' + `${PrintTag.OHOS_REPORT_RESULT}: stream=Tests run: ` + summary.total + ', Failure: ' + summary.failure;
    message += ', Error: ' + summary.error;
    message += ', Pass: ' + summary.pass;
    message += ', Ignore: ' + summary.ignore;
    if (specService.skipSpecNum > 0) {
      message += ', SkipSpec: ' + specService.skipSpecNum;
    }
    message += '\n' + `${PrintTag.OHOS_REPORT_CODE}: ` + (summary.failure > 0 ? -1 : 0) + '\n';
    let isHasError = summary.failure > 0 || summary.error > 0;
    let config = this.coreContext.getDefaultService('config');
    if (config.isBreakOnError() && isHasError) {
      // breakOnError mode description
      message += '\n' + `${PrintTag.OHOS_REPORT_RESULT}: breakOnError model, Stopping whole test suite if one specific test case failed or error` + '\n';
    }
    message += `${PrintTag.OHOS_REPORT_STATUS}: taskconsuming=` + summary.duration + '\n';
    return message;
  }

  // Sends buffered results to main thread via postMessage.
  sendWorkerResults(summary) {
    let sendData = {
      currentThreadName: this.currentThreadName,
      summary: summary
    };
    if (this.isParallelWorker) {
      sendData.reportBuffer = this.reportBuffer;
      sendData.assignedSuites = this.coreContext.getDefaultService('config').assignedSuites || [];
      console.info(`${TAG}  OhReport.taskDone WORKER → postMessage (parallel), bufferEntries=${this.reportBuffer.length}, assignedSuites=${JSON.stringify(sendData.assignedSuites)}`);
    } else {
      console.info(`${TAG}  OhReport.taskDone WORKER → postMessage (legacy)`);
    }
    console.info(`${TAG}, send data to mainThread, ${this.currentThreadName}, ${JSON.stringify(sendData)}`);
    SysTestKit.workerPort.postMessage(sendData);
  }

  incorrectFormat() {
    if (this.coreContext.getDefaultService('config').filterValid.length !== 0) {
      var value = this.coreContext.getDefaultService('config').filterValid;
      var message = 'this param ' + value.join(',') + ' is invalid' + '\n';
      this.delegator.finishTest(message, 0, () => {
      });
    }
  }

  incorrectTestSuiteFormat() {
    if (this.coreContext.getDefaultService('config').filterXdescribe.length !== 0) {
      let value = this.coreContext.getDefaultService('config').filterXdescribe;
      let message = 'xdescribe ' + value.join(',') + ' should not contain it' + '\n';
      this.delegator.finishTest(message, 0, () => {
      });
    }
  }

  async suiteStart(suiteItem) {
    if (this.abilityDelegatorArguments !== null) {
      const suite = suiteItem || this.suiteService.getCurrentRunningSuite();
      let specArr = [];
      this.suiteService.getAllChildSuiteNum(suite, specArr);
      let message = '\n' + `${PrintTag.OHOS_REPORT_SUM}: ` + specArr.length;
      this.suiteService.setCurrentRunningSuiteDesc(this.suiteService.getRootSuite(), suite, '');
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: class=` + this.suiteService.getCurrentRunningSuiteDesc() + '\n';
      if (suite.isSkip) {
        message += `${PrintTag.OHOS_REPORT_STATUS}: skipReason=` + suite.skipReason + '\n';
      }
      if (SysTestKit.workerPort !== null) {
        message += `${PrintTag.OHOS_REPORT_STATUS}: currentWorkerName=` + this.currentThreadName;
      }
      console.info(`${message}`);
      if (this.isParallelWorker) {
        console.info(`${TAG}  OhReport.suiteStart BUFFER suiteDesc="${this.suiteService.getCurrentRunningSuiteDesc()}"`);
        this.reportBuffer.push({ type: 'suiteStart', suiteDesc: this.suiteService.getCurrentRunningSuiteDesc(), messages: [message] });
      } else {
        await SysTestKit.print(message);
      }
      console.info(`${TAG}${suite.description} suiteStart print success`);
    }
  }

  async suiteDone(suiteItem) {
    if (this.abilityDelegatorArguments !== null) {
      const currentRunningSuite = suiteItem || this.suiteService.getCurrentRunningSuite();
      this.suiteService.setCurrentRunningSuiteDesc(this.suiteService.getRootSuite(), currentRunningSuite, '');
      let message = '\n' + `${PrintTag.OHOS_REPORT_STATUS}: class=` + this.suiteService.getCurrentRunningSuiteDesc();
      if (currentRunningSuite.isSkip && currentRunningSuite.skipReason !== '') {
        message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: skipReason=` + currentRunningSuite.skipReason;
      }
      const isPromiseError = currentRunningSuite.isPromiseError;
      if (isPromiseError) {
        message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: shortMsg=Promise(async, await) in describe is not allowed!`;
      }
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: suiteconsuming=` + currentRunningSuite.duration;
      if (currentRunningSuite.hookError) {
        message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: ${currentRunningSuite.hookError.message}`;
      }
      message += '\n';
      if (SysTestKit.workerPort !== null) {
        message += `${PrintTag.OHOS_REPORT_STATUS}: currentWorkerName=` + this.currentThreadName;
      }
      console.info(`${message}`);
      if (this.isParallelWorker) {
        console.info(`${TAG}  OhReport.suiteDone BUFFER suiteDesc="${this.suiteService.getCurrentRunningSuiteDesc()}"`);
        this.reportBuffer.push({ type: 'suiteDone', suiteDesc: this.suiteService.getCurrentRunningSuiteDesc(), messages: [message] });
      } else {
        await SysTestKit.print(message);
      }
      console.info(`${TAG}${currentRunningSuite.description} suiteDone print success`);
    }
  }

  async specStart(specItem) {
    if (this.abilityDelegatorArguments !== null) {
      const spec = specItem || this.specService.currentRunningSpec;
      const suiteDesc = (specItem && specItem._suiteDesc) ? specItem._suiteDesc : this.suiteService.getCurrentRunningSuiteDesc();
      let message = '\n' + `${PrintTag.OHOS_REPORT_STATUS}: class=` + suiteDesc;
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: current=` + (++this.index);
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: id=JS`;
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: numtests=` + this.specService.getTestTotal();
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: stream=`;
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: test=` + spec.description;
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS_CODE}: 1` + '\n';
      if (spec.isSkip) {
        message += `${PrintTag.OHOS_REPORT_STATUS}: skipReason=` + spec.skipReason + '\n';
      }
      if (SysTestKit.workerPort !== null) {
        message += `${PrintTag.OHOS_REPORT_STATUS}: currentWorkerName=` + this.currentThreadName;
      }
      console.info(`${message}`);
      if (this.isParallelWorker) {
        console.info(`${TAG}  OhReport.specStart BUFFER suiteDesc="${suiteDesc}", spec="${spec.description}"`);
        this.reportBuffer.push({ type: 'specStart', suiteDesc: suiteDesc, messages: [message] });
      } else {
        await SysTestKit.print(message);
      }
      console.info(`${TAG}${spec.description} specStart start print success`);
    }
  }

  // Builds spec result message (stack, code, resultCode) from spec status.
  buildSpecResultMessage(spec) {
    let messageStack = '';
    let messageCode = '';
    let resultCode = 0;
    const MAX_MESSAGE_LENGTH = 9000;
    if (!spec) {
      messageCode = '\n';
      resultCode = -3;
    } else if (spec.error) {
      let errorMessage = spec.error?.message?.slice(0, MAX_MESSAGE_LENGTH);
      let expectMessage = spec.expectMsg !== '' ?
        `message: ${spec.expectMsg}, Error in ${spec.description}, ${errorMessage}` :
        `Error in ${spec.description}, ${errorMessage}`;
      messageStack = `${PrintTag.OHOS_REPORT_STATUS}: stack=` + spec.error?.stack?.slice(0, -1);
      messageCode = `${PrintTag.OHOS_REPORT_STATUS}: stream=${expectMessage}\n${PrintTag.OHOS_REPORT_STATUS}: test=${spec.description}\n${PrintTag.OHOS_REPORT_STATUS_CODE}: -1\n`;
      resultCode = -1;
    } else if (spec.fail) {
      let failMessage = spec.fail?.message?.slice(0, MAX_MESSAGE_LENGTH);
      let expectMessage = spec.expectMsg !== '' ?
        `message: ${spec.expectMsg}, Error in ${spec.description}, ${failMessage}` :
        `Error in ${spec.description}, ${failMessage}`;
      messageStack = `${PrintTag.OHOS_REPORT_STATUS}: stack=` + spec.fail?.stack?.slice(0, -1);
      messageCode = `${PrintTag.OHOS_REPORT_STATUS}: stream=${expectMessage}\n${PrintTag.OHOS_REPORT_STATUS}: test=${spec.description}\n${PrintTag.OHOS_REPORT_STATUS_CODE}: -2\n`;
      resultCode = -2;
    } else if (spec.isSkip) {
      messageStack = `${PrintTag.OHOS_REPORT_STATUS}: stream=`;
      messageCode = `${PrintTag.OHOS_REPORT_STATUS}: test=${spec.description}\n${PrintTag.OHOS_REPORT_STATUS_CODE}: -3\n${PrintTag.OHOS_REPORT_STATUS}: skipReason=${spec.skipReason}\n`;
      resultCode = -3;
    } else {
      messageStack = `${PrintTag.OHOS_REPORT_STATUS}: stream=`;
      messageCode = `${PrintTag.OHOS_REPORT_STATUS}: test=${spec.description}\n${PrintTag.OHOS_REPORT_STATUS_CODE}: 0\n`;
      resultCode = 0;
    }
      return { messageStack, messageCode, resultCode };
  }

  // Appends hookError messages for a spec into a single string.
  appendHookErrors(spec) {
    let result = '';
    if (spec && spec.hookError && spec.hookError.length > 0) {
      for (const hookErr of spec.hookError) {
        result += `${PrintTag.OHOS_REPORT_STATUS}: hookError=` + hookErr?.message + '\n';
      }
    }
    return result;
  }

  async specDone(specItem) {
    if (this.abilityDelegatorArguments !== null) {
      const spec = specItem || this.specService.currentRunningSpec;
      const suiteDesc = (specItem && specItem._suiteDesc) ? specItem._suiteDesc : this.suiteService.getCurrentRunningSuiteDesc();
      let message = '\n' + `${PrintTag.OHOS_REPORT_STATUS}: class=` + suiteDesc;
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: current=` + (this.index);
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: id=JS`;
      message += '\n' + `${PrintTag.OHOS_REPORT_STATUS}: numtests=` + this.specService.getTestTotal();
      let { messageStack, messageCode, resultCode } = this.buildSpecResultMessage(spec);
      if (spec) {
        messageCode += `${PrintTag.OHOS_REPORT_STATUS}: consuming=` + spec.duration + '\n';
        messageCode += this.appendHookErrors(spec);
      }
      if (SysTestKit.workerPort !== null) {
        messageCode += `${PrintTag.OHOS_REPORT_STATUS}: currentWorkerName=` + this.currentThreadName;
      }
      console.info(`${message}`);
      console.info(`\n${messageStack}`);
      console.info(`\n${messageCode}`);
      if (this.isParallelWorker) {
        console.info(`${TAG}  OhReport.specDone BUFFER suiteDesc="${suiteDesc}", spec="${spec.description}", resultCode=${resultCode}`);
        this.reportBuffer.push({
          type: 'specDone',
          suiteDesc: suiteDesc,
          messages: [message, messageStack, messageCode],
          resultCode: resultCode
        });
      } else {
        await SysTestKit.print(message);
        await SysTestKit.print(messageStack);
        await SysTestKit.print(messageCode);
      }
      console.info(`${TAG}${spec.description} specDone end print success`);
    }
  }
}

export default OhReport;
